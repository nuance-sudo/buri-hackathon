import { readFileSync } from "node:fs";
import { join } from "node:path";
import iconv from "iconv-lite";
import { CORE_HOURS, hourStart } from "../contracts/constants.js";
import {
  EventTimePrecision, PedestrianQualityFlag as PedQuality,
  WeatherQualityFlag as WeatherQuality, WeatherTimeSemantics,
} from "../contracts/enums.js";
import { PEDESTRIAN_LABELS, PEDESTRIAN_METRICS } from "../contracts/schemas.js";
import type { Row } from "./storage.js";
import { parseDate } from "../contracts/dates.js";
import { pedigree, transitSlot } from "./transit-slot.js";
import type { SourceIdentity } from "./transit-slot.js";

export { parseDate, pedigree };
export type { SourceIdentity };

type CsvRecord = Record<string, string>;
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);

export function csvRows(path: string, encoding: "utf8" | "cp932"): string[][] {
  const bytes = readFileSync(path);
  const input = encoding === "cp932"
    ? iconv.decode(bytes, encoding)
    : new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  if (encoding === "cp932" && input.includes("\uFFFD")) throw new Error(`Invalid CP932 in ${path}`);

  const rows: string[][] = [];
  let cells: string[] = [];
  let field: string | undefined;
  let end = 0;
  const tokens = /"(?:[^"]|"")*"|[^",\r\n]+|,|\r\n|[\r\n]/gy;
  for (const match of input.matchAll(tokens)) {
    const token = match[0];
    end = match.index + token.length;
    if (token === ",") {
      cells.push(field ?? "");
      field = undefined;
    } else if (token === "\r\n" || token === "\n" || token === "\r") {
      if (cells.length || field !== undefined) cells.push(field ?? "");
      rows.push(cells);
      cells = [];
      field = undefined;
    } else {
      if (field !== undefined) throw new Error(`Invalid CSV field in ${path}`);
      field = token.startsWith('"') ? token.slice(1, -1).replaceAll('""', '"') : token;
    }
  }
  if (end !== input.length) throw new Error(`Invalid CSV quoting in ${path}`);
  if (cells.length || field !== undefined) rows.push([...cells, field ?? ""]);
  return rows;
}

function csvRecords(path: string): CsvRecord[] {
  const [header, ...body] = csvRows(path, "utf8");
  if (!header?.length || new Set(header).size !== header.length) throw new Error(`Invalid CSV header in ${path}`);
  return body.filter((row) => row.length).map((row) => {
    if (row.length !== header.length) throw new Error(`Invalid CSV field count in ${path}`);
    return Object.fromEntries(header.map((key, index) => [key, row[index]]));
  });
}

function integer(value: string): number {
  const parsed = Number(value);
  if (!/^[+-]?\d+$/.test(value.trim()) || !Number.isSafeInteger(parsed)) {
    throw new Error(`Invalid integer: ${value}`);
  }
  return parsed;
}

function decimal(value: string): number {
  const parsed = Number(value);
  if (!/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(value.trim()) || !Number.isFinite(parsed)) {
    throw new Error(`Invalid finite decimal: ${value}`);
  }
  return parsed;
}

function localTime(value: string | null | undefined): string | null {
  if (value == null) return null;
  const parts = value.split(":").map(integer);
  const [hour, minute, second = 0] = parts;
  if (parts.length < 2 || parts.length > 3 || hour < 0 || hour > 23 ||
      minute < 0 || minute > 59 || second < 0 || second > 59) {
    throw new Error(`Invalid local time: ${value}`);
  }
  return [hour, minute, second].map((part) => String(part).padStart(2, "0")).join(":");
}

const labelKey = (group: string, label: string) => `${group}/${label}`;
const labels = new Map(PEDESTRIAN_LABELS.map(([group, label, name]) => [labelKey(group, label), name]));
type Metric = typeof PEDESTRIAN_METRICS[number];

export function parsePedestrian(path: string | null, day: string,
                                location: { location_id: string; supports_attributes: boolean | null },
                                provenance: SourceIdentity): Row[] {
  const counts = HOURS.map((): Partial<Record<Metric, number | null>> => ({}));
  const notices: string[] = [];
  let quality: PedQuality = PedQuality.MISSING_SOURCE_FILE;
  let allZero = false;
  if (path !== null) {
    const [, header, ...body] = csvRows(path, "cp932");
    if (!header || header.length !== 26 || header[0] !== "時間" || header[1] !== "" ||
        HOURS.some((hour) => localTime(header[hour + 2]) !== hourStart(day, hour).slice(11, 19))) {
      throw new Error(`Expected 24 ordered JST hours in ${path}`);
    }
    let section = "";
    const metrics = new Set<Metric>();
    for (const row of body) {
      if (!row.some(Boolean)) continue;
      const [group, label, ...cells] = row;
      if (group.startsWith("【お知らせ】") || (group && !row.slice(1).some(Boolean))) {
        notices.push(group);
        continue;
      }
      section = group.trim() || section;
      const metric = labels.get(labelKey(section, label?.normalize("NFKC").trim() ?? ""));
      if (!metric || cells.length !== 24 || metrics.has(metric)) {
        throw new Error(`Invalid pedestrian metric row ${section}/${label} in ${path}`);
      }
      metrics.add(metric);
      for (const hour of HOURS) {
        const count = cells[hour].trim() ? integer(cells[hour]) : null;
        if (count !== null && count < 0) throw new Error(`Negative ${metric} at ${day} ${hour}:00`);
        counts[hour][metric] = count;
      }
    }
    if (!metrics.has("passing_count")) throw new Error(`Missing passing_count metric in ${path}`);
    allZero = counts.every((hour) => hour.passing_count === 0);
    quality = notices.length ? PedQuality.DEVICE_OUTAGE_NOTICE
      : allZero ? PedQuality.ALL_ZERO_UNANNOTATED : PedQuality.OK;
  }

  const suppressAll = notices.length > 0 && allZero;
  const suppressAttributes = !location.supports_attributes || notices.length > 0;
  const attributeMetric = (name: Metric) => name === "male_count" || name === "female_count" || name.startsWith("age_");
  return HOURS.map((hour) => ({
    location_id: location.location_id, observed_date_jst: day, hour_jst: hour,
    observed_at_jst: hourStart(day, hour),
    ...Object.fromEntries(PEDESTRIAN_METRICS.map((name) => [
      name, suppressAll || (suppressAttributes && attributeMetric(name)) ? null : counts[hour][name] ?? null,
    ])),
    is_core_observation_hour: CORE_HOURS.includes(hour), quality_flag: quality,
    notice_text: notices.join("\n") || null, ...pedigree(provenance),
  }));
}

const WEEKDAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
export function weekday(day: string): number {
  return new Date(day + "T00:00:00Z").getUTCDay();
}

export class Feed {
  private constructor(
    readonly uid: string,
    readonly version: string,
    readonly start: string,
    readonly end: string,
    readonly agencyNames: string[],
    readonly routes: CsvRecord[],
    readonly stops: CsvRecord[],
    private readonly calendars: CsvRecord[],
    private readonly exceptions: CsvRecord[],
    private readonly trips: Map<string, CsvRecord>,
    private readonly departures: CsvRecord[],
    readonly provenance: SourceIdentity,
  ) {}

  static read(path: string, uid: string, provenance: SourceIdentity): Feed {
    const load = (file: string) => csvRecords(join(path, file + ".txt"));
    const info = load("feed_info");
    if (info.length !== 1) throw new Error(`Expected one feed_info row for ${uid}`);
    const { feed_version, feed_start_date, feed_end_date } = info[0];
    return new Feed(
      uid, feed_version, parseDate(feed_start_date), parseDate(feed_end_date),
      load("agency").map((row) => row.agency_name.trim()),
      load("routes"), load("stops"), load("calendar"), load("calendar_dates"),
      new Map(load("trips").map((row) => [row.trip_id, row])), load("stop_times"), provenance,
    );
  }

  covers(day: string): boolean {
    return this.start <= day && day <= this.end;
  }

  activeServices(day: string): Set<string> {
    const services = new Set(this.calendars.filter((row) =>
      row[WEEKDAYS[weekday(day)]] === "1" && parseDate(row.start_date) <= day && day <= parseDate(row.end_date),
    ).map((row) => row.service_id));
    for (const row of this.exceptions) {
      if (parseDate(row.date) !== day) continue;
      if (row.exception_type === "1") services.add(row.service_id);
      if (row.exception_type === "2") services.delete(row.service_id);
    }
    return services;
  }

  *serviceDepartures(offset: number, active: ReadonlySet<string>) {
    for (const departure of this.departures) {
      const trip = this.trips.get(departure.trip_id);
      if (!trip) throw new Error(`Unknown trip ${departure.trip_id} in ${this.uid}`);
      if (!departure.departure_time || departure.pickup_type === "1" || !active.has(trip.service_id)) continue;
      const hour = integer(departure.departure_time.split(":")[0]) - offset * 24;
      if (hour >= 0 && hour < 24) yield { stopId: departure.stop_id, hour, trip };
    }
  }
}

export function transitHours(feeds: readonly Feed[], days: readonly string[], stopIds: readonly string[],
                             catalog: SourceIdentity): Row[] {
  const latestFirst = [...feeds].sort((a, b) => {
    if (a.start !== b.start) return a.start < b.start ? 1 : -1;
    return a.uid === b.uid ? 0 : a.uid < b.uid ? 1 : -1;
  });
  return days.flatMap((day) => {
    const feed = latestFirst.find((entry) => entry.covers(day));
    const active = feed?.activeServices(day) ?? new Set<string>();
    const groups = new Map<string, CsvRecord[]>();
    if (feed) {
      const previousDay = new Date(Date.parse(day + "T00:00:00Z") - 86_400_000).toISOString().slice(0, 10);
      // Both civil days must be covered by the selected archive at a version boundary.
      for (const [offset, serviceDay] of [day, previousDay].entries()) {
        if (!feed.covers(serviceDay)) continue;
        const services = offset ? feed.activeServices(serviceDay) : active;
        for (const { stopId, hour, trip } of feed.serviceDepartures(offset, services)) {
          const key = JSON.stringify([stopId, hour]);
          const trips = groups.get(key) ?? [];
          trips.push(trip);
          groups.set(key, trips);
        }
      }
    }
    return stopIds.flatMap((stopId) => HOURS.map((hour) =>
      transitSlot(day, stopId, hour, feed, active, groups.get(JSON.stringify([stopId, hour])) ?? [], catalog),
    ));
  });
}

const WEATHER_METRICS = new Map<string, readonly [string, string, boolean, boolean]>([
  ["天気", ["weather_label", "text", false, false]],
  ["気温", ["air_temperature_c", "degC", false, false]],
  ["降水量", ["precipitation_mm", "mm", true, true]],
  ["日照時間", ["sunshine_hours", "h", true, true]],
  ["降雪", ["snowfall_cm", "cm", true, true]],
  ["積雪", ["snow_depth_cm", "cm", false, true]],
]);
const OBS_METRIC_LABEL = /^(天気|気温|降水量|日照時間|降雪|積雪)(?:\s*[(（].*[)）])?$/;

const OBS_QUALITY = new Map<string, WeatherQuality>([
  ["8", WeatherQuality.NORMAL], ["5", WeatherQuality.QUASI_NORMAL], ["4", WeatherQuality.INSUFFICIENT],
  ["2", WeatherQuality.SUSPECT], ["1", WeatherQuality.MISSING], ["0", WeatherQuality.UNAVAILABLE],
]);
export const USABLE_WEATHER = new Set<WeatherQuality>([
  WeatherQuality.NORMAL, WeatherQuality.QUASI_NORMAL, WeatherQuality.NO_PHENOMENON,
]);

function obsdlValue(raw: string, code: string, phenomenon: string,
                    supportsAbsence: boolean): [number | null, WeatherQuality, boolean | null] {
  const quality = OBS_QUALITY.get(code);
  if (!quality || !["", "0", "1"].includes(phenomenon) || (phenomenon && !supportsAbsence)) {
    throw new Error(`Invalid JMA obsdl quality or phenomenon: ${code}, ${phenomenon}`);
  }
  const value = raw.trim() ? decimal(raw) : null;
  if (!USABLE_WEATHER.has(quality) && quality !== WeatherQuality.INSUFFICIENT) return [null, quality, null];
  if (value === null) throw new Error(`Invalid JMA obsdl numeric measurement: ${raw}`);
  const absent = phenomenon ? phenomenon === "1" : null;
  if (absent && value !== 0) throw new Error(`Nonzero JMA obsdl no-phenomenon measurement: ${raw}`);
  return [value, absent && quality === WeatherQuality.NORMAL ? WeatherQuality.NO_PHENOMENON : quality, absent];
}

function weatherSlot(day: string, hour: number, station: string, metric: string, value: number | null,
                     raw: string, unit: string, accumulated: boolean, quality: WeatherQuality,
                     absent: boolean | null, homogeneity: number | null, primary: boolean,
                     provenance: SourceIdentity): Row {
  return {
    ...pedigree(provenance), station_id: station, observed_date_jst: day, hour_jst: hour,
    metric_key: metric, observed_at_jst: hourStart(day, hour),
    value, raw_value: raw, unit,
    time_semantics: accumulated ? WeatherTimeSemantics.ACCUMULATED_HOUR_SLOT : WeatherTimeSemantics.INSTANT_AT_HOUR_START,
    quality_flag: quality, phenomenon_absent: absent, homogeneity_number: homogeneity, is_primary_source: primary,
  };
}

function obsdlMetrics(rows: string[][], stationName?: string, labels = false) {
  const headerIndex = rows.findIndex((row) => ["年月日時", "年月日 時刻"].includes(row[0]?.trim()));
  if (headerIndex < 0) throw new Error("Missing JMA obsdl hourly header");
  const header = rows[headerIndex];
  const detailOffset = rows.slice(headerIndex + 1, headerIndex + 4)
    .findIndex((row) => row.length > 0 && !row[0].trim() && row.some((cell) => cell.trim() === "品質情報"));
  if (detailOffset < 0) throw new Error("Missing JMA obsdl quality header");
  const detailIndex = headerIndex + 1 + detailOffset;
  const detail = rows[detailIndex];
  const subheaders = rows.slice(headerIndex + 1, detailIndex)
    .filter((row) => row.some((cell) => cell.trim()));
  if ([detail, ...subheaders].some((row) => row.length !== header.length)) {
    throw new Error("Inconsistent JMA obsdl column counts");
  }

  const stations = rows.slice(0, headerIndex).reverse().find((row) => row.length === header.length && !row[0]);
  if (new Set(stations?.slice(1).filter(Boolean)).size > 1 && !stationName) {
    throw new Error("Multi-station JMA obsdl CSV requires an explicit station name");
  }
  const groups = new Map<string, Map<string, number>>();
  for (let index = 1; index < header.length; index++) {
    const label = OBS_METRIC_LABEL.exec(header[index].trim())?.[1];
    if (!label || (!labels && label === "天気") || subheaders.some((row) => row[index].trim())
        || (stationName && stations && stations[index] !== stationName)) continue;
    const field = detail[index].trim();
    const group = groups.get(label) ?? new Map<string, number>();
    if (group.has(field)) throw new Error(`Duplicate JMA obsdl column for ${label}: ${field}`);
    group.set(field, index);
    groups.set(label, group);
  }
  if (!groups.size || [...groups.values()].some((group) => !group.has("") || !group.has("品質情報"))) {
    throw new Error("Missing JMA obsdl value or quality columns");
  }
  return { dataStart: detailIndex + 1, width: header.length, groups };
}

export function primaryWeather(path: string, station: string, provenance: SourceIdentity, stationName?: string, labels = false): Row[] {
  const rows = csvRows(path, "cp932");
  const { dataStart, width, groups } = obsdlMetrics(rows, stationName, labels);
  return rows.slice(dataStart).filter((row) => row.some(Boolean)).flatMap((row) => {
    if (row.length !== width) throw new Error("Invalid JMA obsdl row width");
    const timestamp = /^(\d{4})[/-](\d{1,2})[/-](\d{1,2})\s+(\d{1,2}):00(?::00)?$/.exec(row[0].trim());
    if (!timestamp) throw new Error(`Expected a JMA hourly timestamp: ${row[0]}`);
    const [, year, month, date, rawHour] = timestamp;
    const hour = integer(rawHour);
    if (hour > 24 || year === "0000") throw new Error(`Invalid JMA observation time: ${row[0]}`);
    const day = parseDate(`${year}-${month.padStart(2, "0")}-${date.padStart(2, "0")}`);
    const midnight = Date.parse(day + "T00:00:00Z");
    return [...groups].map(([label, group]) => {
      const [metric, unit, accumulated, supportsAbsence] = WEATHER_METRICS.get(label)!;
      const raw = row[group.get("")!];
      const code = row[group.get("品質情報")!].trim();
      const phenomenon = (row[group.get("現象なし情報")!] ?? "").trim();
      const number = (row[group.get("均質番号")!] ?? "").trim();
      const [value, quality, absent] = obsdlValue(raw, code, phenomenon, supportsAbsence);
      const local = new Date(midnight + (hour - Number(accumulated)) * 3600_000);
      if (metric === "weather_label") {
        const names = ["", "快晴", "晴れ", "薄曇", "曇", "煙霧", "砂じん嵐", "地ふぶき", "霧", "霧雨",
          "雨", "みぞれ", "雪", "あられ", "ひょう", "雷", "しゅう雨または止み間のある雨", "着氷性の雨"];
        return weatherSlot(local.toISOString().slice(0, 10), local.getUTCHours(), station, metric,
          null, names[value ?? 0] ?? "", unit, false, quality, null, number ? integer(number) : null, true, provenance);
      }
      return weatherSlot(local.toISOString().slice(0, 10), local.getUTCHours(), station, metric,
        value, raw, unit, accumulated, quality, absent, number ? integer(number) : null, true, provenance);
    });
  });
}

export function auxiliaryWeather(path: string, station: string, day: string, provenance: SourceIdentity): Row[] {
  return csvRows(path, "cp932").map((row) => {
    if (row.length !== 4) throw new Error(`Expected four auxiliary weather fields in ${path}`);
    return row;
  }).flatMap(([rawHour, condition, temperature, snow]) => {
    const hour = integer(rawHour);
    if (hour < 0 || hour > 23) throw new Error(`Invalid auxiliary weather hour: ${rawHour}`);
    return [
      ["air_temperature_c", temperature, "degC"], ["weather_label", condition, "text"], ["snow_depth_cm", snow, "cm"],
    ].map(([metric, raw, unit]) => weatherSlot(day, hour, station, metric, raw && unit !== "text" ? decimal(raw) : null,
      raw, unit, false, WeatherQuality.UNVERIFIED_AUXILIARY, null, null, false, provenance));
  });
}

interface RawSession {
  dateJst: string;
  startTimeJst: string | null;
  endTimeJst: string | null;
  baselineDateJst?: string;
  comparisonCameraId?: string;
  comparisonWindowStartJst?: string;
  comparisonWindowEndJst?: string;
}

export interface RawEvent {
  event_id: string;
  event_name: string;
  time_precision: EventTimePrecision;
  venue_location_id: string;
  nearby_camera_ids: string[];
  source_url: string;
  notes: string;
  sessions: RawSession[];
}

const SESSION_TIMES = {
  [EventTimePrecision.EXACT_DATETIME]: [true, true],
  [EventTimePrecision.MULTI_DAY_PER_DAY_HOURS]: [true, true],
  [EventTimePrecision.START_TIME_ONLY]: [true, false],
  [EventTimePrecision.DATE_ONLY]: [false, false],
} as const;

export function eventRows(entries: RawEvent[], provenance: SourceIdentity): [Row[], Row[]] {
  const events: Row[] = [];
  const sessions: Row[] = [];
  const { fetched_at_jst, ...source } = pedigree(provenance);
  for (const { sessions: rawSessions, ...event } of entries) {
    const precision = event.time_precision;
    if (!Object.hasOwn(SESSION_TIMES, precision)) throw new Error(`Unknown event precision: ${precision}`);
    if (!rawSessions.length || (rawSessions.length > 1) !== (precision === EventTimePrecision.MULTI_DAY_PER_DAY_HOURS)) {
      throw new Error(`Unexpected session count for ${event.event_id}`);
    }
    events.push({ ...event, ...source, source_fetched_at_jst: fetched_at_jst });
    const [expectsStart, expectsEnd] = SESSION_TIMES[precision];
    for (const raw of rawSessions) {
      const day = parseDate(raw.dateJst);
      const start = localTime(raw.startTimeJst);
      const end = localTime(raw.endTimeJst);
      if ((start !== null) !== expectsStart || (end !== null) !== expectsEnd || (start && end && start >= end)) {
        throw new Error(`Invalid session time for ${event.event_id} on ${day}`);
      }
      const baseline = raw.baselineDateJst ? parseDate(raw.baselineDateJst) : null;
      const from = localTime(raw.comparisonWindowStartJst);
      const to = localTime(raw.comparisonWindowEndJst);
      if (baseline && (!raw.comparisonCameraId || !start || !end || !from || !to || !(start <= from && from < to && to <= end))) {
        throw new Error(`Invalid comparison window for ${event.event_id} on ${day}`);
      }
      sessions.push({
        event_id: event.event_id, session_date_jst: day, start_time_jst: start, end_time_jst: end,
        time_precision: precision, baseline_date_jst: baseline, comparison_camera_id: raw.comparisonCameraId ?? null,
        comparison_window_start_jst: from, comparison_window_end_jst: to,
      });
    }
  }
  return [events, sessions];
}
