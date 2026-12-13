import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { DuckDBParquetAdapter } from "../adapters/duckdb-local.js";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import { createTable, publish, tableEntry } from "../adapters/fixture-builder.js";
import { loadLocalExtensions } from "../adapters/local-extensions.js";
import { populateMarts } from "../adapters/marts.js";
import { FABRIC_MANIFEST, LOCAL_MANIFEST, connect, copyParquet, select, sqlString, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import type { AnalyticsRepository, DateRange, LocationFilter, SnapshotManifest } from "../adapters/ports.js";
import type { AnalyticsResult, Event, Location } from "../contracts/models.js";
import { CoordinatePrecision, DataClassification, EventTimePrecision, LocationType } from "../contracts/enums.js";
import { CORE_HOURS, CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE, hourStart } from "../contracts/constants.js";
import { TABLES, TYPE_MAPPINGS } from "../contracts/schemas.js";
import { startLocalServer } from "./local-server.js";

type DayHours = Record<string, Record<string, (number | null)[]>>;
type PrototypePedestrians = {
  sites: { id: string; name: string; areaId: string; position: [number, number]; precision: string; basisNote: string }[];
  counts: DayHours;
  unannotatedZeroHours: Record<string, Record<string, number[]>>;
};

function prototypeJson<T>(html: string, id: string): { data: T; hash: string } {
  const content = html.match(new RegExp(`<script type="application/json" id="${id}">([\\s\\S]+?)</script>`))?.[1];
  if (!content) throw new Error(`Missing ${id} in map prototype`);
  return { data: JSON.parse(content), hash: createHash("sha256").update(content).digest("hex") };
}

type PrototypeStop = {
  id: string;
  name: string;
  lat: number;
  lon: number;
  wk_hourly: number[];
  we_hourly: number[];
};

const prototypeTramFeeds = [
  { uid: "e1621ea0", start: "2025-09-01", end: "2026-04-14" },
  { uid: "0abf15c1", start: "2026-03-14", end: "2027-03-13" },
].map((feed) => ({ ...feed, agency_names: ["富山地方鉄道"], route_types: [3] }));

async function prototypeSnapshot(html: string, output: string) {
  if (existsSync(join(output, LOCAL_MANIFEST))) return;
  const { data: pedestrian, hash: pedestrianHash } = prototypeJson<PrototypePedestrians>(html, "pedestrian-data");
  const { data: weather, hash: weatherHash } = prototypeJson<Record<string, string[][]>>(html, "calendar-weather");
  const holidayBlock = html.match(/const holidayNames = \{([^}]+)\}/)?.[1];
  if (!holidayBlock) throw new Error("Missing holiday calendar in map prototype");
  const holidays = new Set([...holidayBlock.matchAll(/'(\d{4}-\d{2}-\d{2})':/g)].map((match) => match[1]));
  const { data: gtfs, hash: gtfsHash } = prototypeJson<{ stops: PrototypeStop[] }>(html, "gtfs-data");
  const { data: historical, hash: historicalHash } = prototypeJson<Record<string, [number[], number[]]>>(html, "historical-tram-data");
  const classifications = ["observed", "estimated", "scheduled"] as const;
  const transitTargetDates = Object.keys(pedestrian.counts);
  const isHolidayService = (day: string) => holidays.has(day) || new Date(day + "T00:00:00Z").getUTCDay() % 6 === 0;
  const datasetVersion = "map-prototype-2026";
  const fetchedAt = "2026-12-06T00:00:00+09:00";
  const notes = "地図プロトタイプ収録データからのローカルプレビュー。時別の人流・気象は収録範囲の 05–23 時。";
  const governance = (source_id: string, data_classification: typeof classifications[number]) =>
    ({ source_id, data_classification, dataset_version: datasetVersion, fetched_at_jst: fetchedAt });
  const source = (id: string, domain: string, name: string, url: string, hash: string, classification: typeof classifications[number]) =>
    ({ ...governance(id, classification), domain, source_name: name, source_url: url, content_sha256: hash,
      attribution_text: name, license_note: "出典を表示し、プロトタイプ収録分をローカルで使用", notes });
  const passages = governance("prototype-pedestrian", "observed");
  const met = governance("prototype-weather", "observed");
  const stations = governance("prototype-locations", "estimated");
  const tramSourceId = "prototype-transit";
  const tramSources = prototypeTramFeeds.map((feed, index) => ({
    ...source(tramSourceId, "transit", "富山地方鉄道 市内電車 GTFS（GTFSデータリポジトリ AIGID）",
      "https://api.gtfs-data.jp/v2/organizations/chitetsu/feeds/chitetsushinaidensha", index === 0 ? historicalHash : gtfsHash, "scheduled"),
    dataset_version: feed.uid, license_note: "CC0 1.0",
    notes: "プロトタイプ収録の 05–23 時の予定便数。便ごとの系統 ID・サービス ID は収録されていません。",
  }));
  const latestTramSource = tramSources[1];
  const stationId = "47607";
  const nullableCounts = Object.fromEntries(TABLES.fact_pedestrian_hourly.columns.filter((field) => field.nullable)
    .map((field) => [field.name, null]));
  const rows: Record<string, Row[]> = {
    dim_dataset_provenance: [
      ...tramSources,
      source(passages.source_id, "pedestrian", "富山市 AI カメラ", "https://www.city.toyama.lg.jp/", pedestrianHash, "observed"),
      source(stations.source_id, "location", "富山市 AI カメラ位置（参照座標）", "https://www.city.toyama.lg.jp/", pedestrianHash, "estimated"),
      source(met.source_id, "weather", "気象庁 富山地方気象台（47607）", "https://www.data.jma.go.jp/risk/obsdl/", weatherHash, "observed"),
      source("prototype-calendar", "calendar", "内閣府 国民の祝日", "https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html",
        createHash("sha256").update(holidayBlock).digest("hex"), "observed"),
    ],
    dim_location: [...pedestrian.sites.map((site) => ({
      ...stations, location_id: site.id, location_type: "camera", display_name: site.name, area_id: site.areaId,
      crs: CRS, longitude: site.position[0], latitude: site.position[1], coordinate_precision: site.precision,
      coordinate_basis_note: site.basisNote, camera_count: null, schema_variant: null, supports_attributes: null,
      direction_breakdown_type: null,
    })), ...gtfs.stops.map((stop) => ({
      ...governance(tramSourceId, "scheduled"), dataset_version: latestTramSource.dataset_version,
      location_id: stop.id, location_type: "tram_stop", display_name: stop.name, area_id: "toyama",
      crs: CRS, longitude: stop.lon, latitude: stop.lat, coordinate_precision: CoordinatePrecision.GTFS_STOP_OFFICIAL,
      coordinate_basis_note: "GTFS stops.txt の電停参照座標", camera_count: null, schema_variant: null,
      supports_attributes: null, direction_breakdown_type: null,
    }))],
    fact_transit_stop_hourly: transitTargetDates.flatMap((day) => {
      const index = prototypeTramFeeds[1].start <= day ?
        (day <= prototypeTramFeeds[1].end ? 1 : -1) : (day >= prototypeTramFeeds[0].start ? 0 : -1);
      const feed = prototypeTramFeeds[index];
      const scheduleSource = tramSources[index] ?? latestTramSource;
      const weekend = isHolidayService(day);
      return gtfs.stops.flatMap((stop) => {
        const hourly = !feed ? undefined : index === 0 ? historical[stop.id][Number(weekend)] :
          weekend ? stop.we_hourly : stop.wk_hourly;
        return CORE_HOURS.map((hour, slot) => ({
          ...governance(tramSourceId, "scheduled"), dataset_version: scheduleSource.dataset_version,
          stop_id: stop.id, service_date_jst: day, hour_jst: hour, observed_at_jst: hourStart(day, hour),
          scheduled_departures: hourly?.[slot] ?? null, active_service_ids: feed ? [] : null, route_ids: feed ? [] : null,
          feed_uid: feed?.uid ?? null, feed_version: feed?.uid ?? null, feed_start_date: feed?.start ?? null,
          feed_end_date: feed?.end ?? null,
          validity_status: feed ? "valid" : "out_of_feed_validity",
        }));
      });
    }),
    dim_datetime_jst: transitTargetDates.flatMap((day) => {
      const dow = new Date(day + "T00:00:00Z").getUTCDay();
      const weekend = dow === 0 || dow === 6;
      const holiday = holidays.has(day);
      return Array.from({ length: 24 }, (_, hour) => ({
        observed_at_jst: hourStart(day, hour), date_jst: day, hour_jst: hour, day_of_week_iso: dow || 7,
        day_of_week_ja: "日月火水木金土"[dow], is_weekend: weekend, is_national_holiday: holiday,
        calendar_day_type: weekend || holiday ? "weekend_holiday" : "weekday", is_core_observation_hour: hour >= 5,
      }));
    }),
    fact_pedestrian_hourly: Object.entries(pedestrian.counts).flatMap(([day, sites]) =>
      Object.entries(sites).flatMap(([id, values]) => values.map((value, index) => {
        const hour = CORE_HOURS[index];
        const zeroWarning = pedestrian.unannotatedZeroHours[day]?.[id]?.includes(hour);
        return { ...nullableCounts, ...passages, location_id: id, observed_date_jst: day, hour_jst: hour,
          observed_at_jst: hourStart(day, hour), passing_count: value, is_core_observation_hour: true,
          quality_flag: value === null ? "missing_source_file" : zeroWarning ? "all_zero_unannotated" : "ok" };
      }))),
    fact_weather_hourly: Object.entries(weather).flatMap(([day, values]) => values.flatMap((measurements, index) =>
      [["weather_label", "text"], ["air_temperature_c", "degC"], ["precipitation_mm", "mm"], ["sunshine_hours", "h"]]
        .map(([metric, unit], column) => {
          const raw = measurements[column];
          const numeric = raw?.trim() && raw !== "--" && Number.isFinite(Number(raw)) ? Number(raw) : null;
          return { ...met, station_id: stationId, observed_date_jst: day, hour_jst: CORE_HOURS[index],
            observed_at_jst: hourStart(day, CORE_HOURS[index]), metric_key: metric, value: column ? numeric : null,
            raw_value: raw ?? null, unit, time_semantics: column >= 2 ? "accumulated_hour_slot" : "instant_at_hour_start",
            quality_flag: column ? numeric === null ? "missing" : "normal" : raw ? "normal" : "missing",
            phenomenon_absent: null, homogeneity_number: null, is_primary_source: true };
        }))),
  };

  await publish(output, LOCAL_MANIFEST, async (staging) => {
    const { db, close } = await connect([staging]);
    const tables: SnapshotManifest["tables"] = {};
    try {
      for (const table of Object.values(TABLES)) {
        await createTable(db, table);
        if (!rows[table.name]?.length) continue;
        const file = join(staging, table.name + ".json");
        writeJson(file, rows[table.name]);
        const types = table.columns.map((column) => `${column.name}: ${sqlString(TYPE_MAPPINGS[column.logicalType].duckdb)}`);
        await db.run(`INSERT INTO ${table.name} BY NAME SELECT * FROM read_json(${sqlString(file)}, format='array', columns={${types.join(", ")}})`);
        unlinkSync(file);
      }
      await populateMarts(db, met.source_id, stationId);
      for (const table of Object.values(TABLES)) {
        const file = join(staging, table.name + ".parquet");
        await copyParquet(db, `SELECT * FROM ${table.name} ORDER BY ${table.primaryKey.join(", ")}`, file);
        const [{ count }] = await select(db, `SELECT count(*) AS count FROM ${table.name}`);
        tables[table.name] = tableEntry(table, [file], staging, Number(count));
      }
      return {
        format: "duckdb-parquet", schema_version: SCHEMA_VERSION, timezone: TIMEZONE, crs: CRS,
        data_classification: classifications, notes: [...GOVERNANCE_NOTES, notes], tables,
        generation: { source_format: "map-prototype-local-preview", primary_weather_source_id: met.source_id,
          primary_weather_station_id: stationId, transit_target_dates: transitTargetDates, transit_catalog_source_id: tramSourceId,
          calendar_source_id: "prototype-calendar", transit_feeds: prototypeTramFeeds },
      };
    } finally {
      close();
    }
  });
}

type PrototypeEvent = {
  name: string;
  shortLabel?: string;
  timePrecision: string;
  sourceUrl: string;
  sourceFetchedAt: string;
  note: string;
  nearbyCameraIds: string[];
  sessions: { dateJst: string; startTimeJst: string | null; endTimeJst: string | null }[];
  venue: { name: string; longitude: number; latitude: number; coordinatePrecision: string; note: string };
};

function prototypeEvents(html: string): { events: Event[]; venues: Location[] } {
  const { data } = prototypeJson<PrototypeEvent[]>(html, "calendar-events");
  const venues: Location[] = [];
  const events: Event[] = data.map((entry, idx) => {
    const id = `PROTO_EVT_${String(idx + 1).padStart(2, "0")}`;
    const venueId = `${id}_VENUE`;
    venues.push({
      locationId: venueId,
      locationType: LocationType.EVENT_VENUE,
      displayName: entry.venue.name,
      areaId: "toyama",
      crs: CRS,
      longitude: entry.venue.longitude,
      latitude: entry.venue.latitude,
      coordinatePrecision: entry.venue.coordinatePrecision as CoordinatePrecision,
      coordinateBasisNote: entry.venue.note,
      cameraCount: null,
      schemaVariant: null,
      supportsAttributes: null,
      directionBreakdownType: null,
      dataClassification: DataClassification.ESTIMATED,
      sourceId: "prototype-events",
      datasetVersion: "map-prototype-2026",
      fetchedAtJst: entry.sourceFetchedAt,
    });
    return {
      eventId: id,
      eventName: entry.name,
      timePrecision: entry.timePrecision as EventTimePrecision,
      venueLocationId: venueId,
      nearbyCameraIds: entry.nearbyCameraIds,
      dataClassification: DataClassification.SCHEDULED,
      sourceUrl: entry.sourceUrl,
      sourceFetchedAtJst: entry.sourceFetchedAt,
      sourceId: "prototype-events",
      datasetVersion: "map-prototype-2026",
      notes: entry.note,
      sessions: entry.sessions.map((s) => ({
        dateJst: s.dateJst,
        startTimeJst: s.startTimeJst,
        endTimeJst: s.endTimeJst,
        timePrecision: entry.timePrecision as EventTimePrecision,
        baselineDateJst: null,
        comparisonCameraId: entry.nearbyCameraIds[0] ?? null,
        comparisonWindowStartJst: s.startTimeJst,
        comparisonWindowEndJst: s.endTimeJst,
      })),
    };
  });
  return { events, venues };
}

function withPrototypeEvents(base: AnalyticsRepository, html: string): AnalyticsRepository {
  const extra = prototypeEvents(html);
  // Keep a single receiver for every query. Inheriting a live DuckDB connection
  // via Object.create would split its pending queue when switching views.
  const listEvents = base.listEvents.bind(base);
  const listLocations = base.listLocations.bind(base);
  base.listEvents = async (filter: DateRange = {}): Promise<AnalyticsResult<Event>> => {
    const original = await listEvents(filter);
    const existingNames = new Set(original.items.map((item) => item.eventName));
    const added = extra.events
      .filter((item) => !existingNames.has(item.eventName))
      .map((item) => ({
        ...item,
        sessions: item.sessions.filter((s) =>
          (!filter.dateFrom || s.dateJst >= filter.dateFrom) && (!filter.dateTo || s.dateJst <= filter.dateTo)),
      }))
      .filter((item) => item.sessions.length > 0);
    return { ...original, items: [...original.items, ...added] };
  };
  base.listLocations = async (filter: LocationFilter = {}): Promise<AnalyticsResult<Location>> => {
    const original = await listLocations(filter);
    if (filter.locationType && filter.locationType !== LocationType.EVENT_VENUE) return original;
    if (filter.areaId && filter.areaId !== "toyama") return original;
    const existingIds = new Set(original.items.map((item) => item.locationId));
    const added = extra.venues.filter((venue) => !existingIds.has(venue.locationId));
    return { ...original, items: [...original.items, ...added] };
  };
  return base;
}

const { values } = parseArgs({ options: {
  port: { type: "string", default: "4174" },
  "from-prototype": { type: "boolean" },
  "forecast-root": { type: "string" },
} });
const port = Number(values.port);
if (!/^\d+$/.test(values.port!) || port > 65535) throw new Error("Expected --port from 0 to 65535");
const fabric = ".artifacts/real-2026-full/fabric-v2";
const preview = ".artifacts/preview";
const fromFabric = !values["from-prototype"] && existsSync(join(fabric, FABRIC_MANIFEST));
const meshGold = ".artifacts/issue-32/gold";
const urbanGold = ".artifacts/issue-33/gold";
if (!existsSync(meshGold) || !existsSync(urbanGold)) {
  console.warn("利用できる MESH＋／都市構造の Gold ディレクトリを読み込みます。欠けている特徴量は表示されません。");
}
const extensions = await loadLocalExtensions({
  "mesh-gold": existsSync(meshGold) ? meshGold : undefined,
  "urban-gold": existsSync(urbanGold) ? urbanGold : undefined,
  "tram-network": "data/reference/toyama_tram_network.json",
  "parking-reference": "data/reference/toyama_municipal_parking_r6.json",
});
const prototypeHtml = existsSync("docs/map-prototype.html") ? readFileSync("docs/map-prototype.html", "utf8") : "";
let directory = fabric;
if (!fromFabric) {
  const version = createHash("sha256").update(prototypeHtml).digest("hex").slice(0, 12);
  directory = join(preview, `tram-v1-${version}`);
  await prototypeSnapshot(prototypeHtml, directory);
  console.log(`プロトタイプの収録データを使用 · ${directory}`);
}
const baseRepository = fromFabric ? new FabricLakehouseSnapshotAdapter(directory, extensions)
  : new DuckDBParquetAdapter(directory, LOCAL_MANIFEST, extensions);
const repository = prototypeHtml ? withPrototypeEvents(baseRepository, prototypeHtml) : baseRepository;
const { server, origin } = await startLocalServer({
  sourceMode: "local-duckdb",
  provider: { async getRepository() { return { version: fromFabric ? "toyama-fabric" : "toyama-prototype", repository }; } },
  logError: (error) => console.error(error),
}, { port, webRoot: resolve("apps/web/dist"), forecastRoot: values["forecast-root"] });
console.log(origin);
const close = () => server.close(() => { void baseRepository.close(); });
process.once("SIGTERM", close);
process.once("SIGINT", close);
