import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { DEFAULT_SOURCE, buildFixture } from "../src/adapters/fixture-builder.js";
import { eventRows, parsePedestrian } from "../src/adapters/normalization.js";
import type { RawEvent, SourceIdentity } from "../src/adapters/normalization.js";
import type { SnapshotManifest } from "../src/adapters/ports.js";
import { connect, readJson, select, sha256, writeJson } from "../src/adapters/storage.js";
import { CRS, PEDESTRIAN_NOTE, RIPPLE_NOTE, TIMEZONE, TRANSIT_NOTE, WALKING_NOTE } from "../src/contracts/constants.js";
import { camelCaseRow, serializeAnalyticsResult } from "../src/contracts/models.js";
import type { PedestrianCount } from "../src/contracts/models.js";
import { PEDESTRIAN_METRICS } from "../src/contracts/schemas.js";

const DAY = "2026-05-04";
const CAM = "SYN_CAM_01";
const STOP = "SYN_STOP_01";
const temp = mkdtempSync(join(tmpdir(), "toyama-adapter-"));
const local = join(temp, "local");
let repo: DuckDBParquetAdapter;

beforeAll(async () => {
  await buildFixture(local);
  repo = new DuckDBParquetAdapter(local);
});
afterAll(async () => {
  await repo?.close();
  rmSync(temp, { force: true, recursive: true });
});

describe("DuckDB / Parquet repository", () => {
  it("upserts identical receipts and publishes deterministic snapshots on concurrent reruns", async () => {
    const duplicateSource = join(temp, "duplicate-source");
    cpSync(DEFAULT_SOURCE, duplicateSource, { recursive: true });
    const path = join(duplicateSource, "pedestrian/receipts.json");
    const receipts = readJson<unknown[]>(path);
    writeJson(path, [...receipts, receipts[0], receipts[0], receipts[0]]);
    const second = join(temp, "second");
    const manifests = await Promise.all([buildFixture(second, duplicateSource), buildFixture(second, duplicateSource)]);
    const manifest = readJson<SnapshotManifest>(join(local, "manifest.json"));
    for (const result of manifests) {
      expect(result).toBe(join(second, "manifest.json"));
      expect(readJson(result)).toEqual(manifest);
    }
    for (const table of Object.values(manifest.tables)) {
      for (const [file, digest] of Object.entries(table.files)) expect(sha256(join(second, file))).toBe(digest);
    }
    expect(manifest.tables.fact_pedestrian_hourly.row_count).toBe(10 * 24);
    expect(manifest.generation.primary_weather_station_id).toBe("SYN_MET_01");
  });

  it("returns typed camelCase JSON and source attribution for location filters", async () => {
    const all = await repo.listLocations();
    expect(all.items).toHaveLength(8);
    const result = await repo.listLocations({ locationType: "camera", areaId: "SYN_A" });
    expect(JSON.parse(serializeAnalyticsResult(result))).toEqual(result);
    expect(Object.keys(result).sort()).toEqual(["crs", "dataClassification", "items", "notes", "provenance", "timezone"]);
    expect(result).toMatchObject({ timezone: TIMEZONE, crs: CRS, dataClassification: "synthetic_fixture" });
    expect(result.items.map((location) => location.locationId)).toEqual(["SYN_CAM_01", "SYN_CAM_02"]);
    expect(result.provenance).toHaveLength(1);
    expect(result.provenance[0]).toMatchObject({
      sourceUrl: "https://example.invalid/locations",
      fetchedAtJst: expect.stringMatching(/\+09:00$/),
      contentSha256: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(await repo.getProvenance()).toHaveLength(9);
  });

  it("preserves all three pedestrian schema families and the correct direction components", async () => {
    const { items: [one, two, three] } = await repo.getPedestrianCounts({ dateFrom: DAY, dateTo: DAY, hourJst: 10 });
    const keys = Object.keys(camelCaseRow(Object.fromEntries(PEDESTRIAN_METRICS.map((key) => [key, null])))) as (keyof PedestrianCount)[];
    expect([one, two, three].map((row) => keys.filter((key) => typeof row[key] === "number").length)).toEqual([16, 10, 22]);
    expect(one.dwell30s1mCount).toBe(2);
    expect(keys.filter((name) => /^(age|male|female)/.test(name)).every((key) => two[key] === null)).toBe(true);
    const sum = (values: (number | null)[]) => {
      expect(values.every((value) => value !== null)).toBe(true);
      return values.reduce<number>((total, value) => total + (value ?? 0), 0);
    };
    expect(two.passingCount).toBe(sum([two.dirEastCount, two.dirWestCount, two.dirSouthCount, two.dirNorthCount]));
    expect(three.passingCount).toBe(sum([
      three.dirSouthCount, three.dirNorthCount, three.elevatorUpCount, three.elevatorDownCount, three.stairsUpCount, three.stairsDownCount,
    ]));
    expect(three.dirEastCount).toBeNull();
    expect(one.dirSouthCount).toBeNull();
    const raw = iconv.decode(readFileSync(join(DEFAULT_SOURCE, `pedestrian/01_${DAY}.csv`)), "cp932");
    expect(raw).toContain("\r\n");
    expect(raw).toContain("１分");
    expect(raw).toContain(",0:00,1:00,");
  });

  it("distinguishes recorded zero, missing files, outage notices and core JST slots", async () => {
    async function get(day: string, locationId = CAM) {
      const { items } = await repo.getPedestrianCounts({ locationId, dateFrom: day, dateTo: day, hourJst: 10 });
      expect(items).toHaveLength(1);
      return items[0];
    }
    expect(await get("2026-05-02")).toMatchObject({ passingCount: null, qualityFlag: "missing_source_file" });
    expect(await get("2026-05-03")).toMatchObject({ passingCount: 0, qualityFlag: "all_zero_unannotated" });
    expect(await get("2026-05-05", "SYN_CAM_03")).toMatchObject({
      passingCount: null, qualityFlag: "device_outage_notice", noticeText: expect.stringMatching(/^【お知らせ】/),
    });
    expect(await get("2026-05-01")).toMatchObject({
      passingCount: 7, maleCount: null, age10Count: null, qualityFlag: "device_outage_notice",
    });
    const filter = { locationId: CAM, dateFrom: DAY, dateTo: DAY };
    const { items, notes } = await repo.getPedestrianCounts(filter);
    expect(items).toHaveLength(24);
    expect(notes).toContain(PEDESTRIAN_NOTE);
    expect(items.filter((row) => !row.isCoreObservationHour).map((row) => [row.hourJst, row.passingCount])).toEqual([
      [0, 2], [1, 0], [2, 0], [3, 0], [4, 3],
    ]);
    expect(items[0].observedAtJst).toBe("2026-05-04T00:00:00+09:00");
    expect((await repo.getPedestrianCounts({ ...filter, coreHoursOnly: true })).items).toHaveLength(19);
  });

  it("handles scheduled GTFS departures, overlapping archives, holidays and midnight rollover", async () => {
    async function schedule(day: string) {
      const result = await repo.getTransitStopHourly(day, STOP);
      expect(result.notes).toContain(TRANSIT_NOTE);
      expect(result.items).toHaveLength(24);
      return result.items;
    }
    const normal = await schedule("2026-05-11");
    expect(normal[10]).toMatchObject({ scheduledDepartures: 1, feedUid: "SYN_REGULAR" });
    expect(normal[3]).toMatchObject({ scheduledDepartures: 0, routeIds: [] });
    const special = await schedule("2026-05-01");
    expect(special[10]).toMatchObject({
      scheduledDepartures: 2, feedUid: "SYN_SPECIAL", routeIds: ["SYN_R"], feedStartDate: "2026-05-01",
    });
    expect((await schedule("2026-05-02"))[0].scheduledDepartures).toBe(1);
    const holiday = await schedule(DAY);
    expect(holiday[10].scheduledDepartures).toBe(0);
    expect(holiday[11]).toMatchObject({ scheduledDepartures: 2, activeServiceIds: ["WE"], feedUid: "SYN_SPECIAL" });
    for (const day of ["2025-05-01", "2025-05-02"]) {
      expect((await schedule(day))[10]).toMatchObject({
        scheduledDepartures: null, routeIds: null, feedUid: null, validityStatus: "out_of_feed_validity",
      });
    }
    expect(repo.snapshotMetadata.generation.transit_feeds).toHaveLength(2);
    for (const feed of repo.snapshotMetadata.generation.transit_feeds) {
      expect(feed).toMatchObject({ route_types: [3], agency_names: ["Synthetic Operator"] });
    }
    expect(readFileSync(join(DEFAULT_SOURCE, "transit/regular/agency.txt"), "utf8")).toContain("Synthetic Operator  ,");
    expect((await repo.getTransitStopHourly(DAY, "SYN_STOP_03")).items[11].scheduledDepartures).toBe(0);
    await expect(repo.getTransitStopHourly("2026-05-12", STOP)).rejects.toThrow("was not materialized");
  });

  it("preserves JMA notation, accumulation slots and isolated auxiliary weather", async () => {
    const { items } = await repo.getWeatherHourly();
    const weather = new Map(items.map((row) => [`${row.observedDateJst}/${row.hourJst}/${row.metricKey}`, row]));
    const get = (hour: number, metric: string, day = DAY) => weather.get(`${day}/${hour}/${metric}`);
    expect(items.every((row) => row.isPrimarySource)).toBe(true);
    expect(get(10, "air_temperature_c")).toMatchObject({ value: 20.1, timeSemantics: "instant_at_hour_start" });
    expect(get(10, "precipitation_mm")).toMatchObject({
      value: 0, rawValue: "0.0", phenomenonAbsent: null, timeSemantics: "accumulated_hour_slot",
    });
    expect(get(11, "precipitation_mm")).toMatchObject({
      value: 0, rawValue: "--", phenomenonAbsent: true, qualityFlag: "no_phenomenon", homogeneityNumber: 2,
    });
    expect(get(23, "precipitation_mm", "2026-05-03")?.value).toBe(1.2);
    expect(get(0, "air_temperature_c")?.value).toBe(15);
    expect(get(0, "precipitation_mm")?.value).toBe(0.3);
    const byRaw = new Map(items.map((row) => [row.rawValue, row]));
    for (const [raw, qualityFlag] of [["×", "missing"], ["///", "unavailable"], ["#", "suspect"],
      ["", "unavailable"], ["23.5 #", "suspect"]]) {
      expect(byRaw.get(raw)).toMatchObject({ value: null, qualityFlag });
    }
    expect(byRaw.get("15.1)")).toMatchObject({ value: 15.1, qualityFlag: "quasi_normal" });
    expect(byRaw.get("1.1]")).toMatchObject({ value: 1.1, qualityFlag: "insufficient" });
    const filter = { dateFrom: DAY, dateTo: DAY, stationId: "SYN_MET_AUX" };
    const aux = (await repo.getWeatherHourly({ ...filter, includeAuxiliary: true })).items;
    expect(aux).toHaveLength(6);
    expect(aux.every((row) => row.qualityFlag === "unverified_auxiliary" && !row.isPrimarySource)).toBe(true);
    expect(aux.find((row) => row.hourJst === 10 && row.metricKey === "snow_depth_cm")?.value).toBe(0);
    expect(get(10, "snow_depth_cm")?.value).toBeNull();
    expect(iconv.decode(readFileSync(join(DEFAULT_SOURCE, "weather/auxiliary.csv")), "cp932").split("\r\n")[0]).toBe("0,晴,15.2,0.0");
    expect(aux.filter((row) => row.hourJst === 10).map((row) => [row.metricKey, row.rawValue])).toEqual([
      ["air_temperature_c", "21.6"], ["snow_depth_cm", "0.0"], ["weather_label", "晴"],
    ]);
    expect((await repo.getWeatherHourly(filter)).items).toHaveLength(0);
    const gold = (await repo.readTable("gold_pedestrian_hourly_with_weather")).find(
      (row) => row.location_id === CAM && row.observed_date_jst === DAY && row.hour_jst === 10,
    );
    expect(gold).toMatchObject({
      air_temperature_c: 20.1, precipitation_mm: 0, sunshine_hours: 0.4, is_national_holiday: true, day_of_week_iso: 1,
    });
  });

  it("keeps all four event precision levels and filters per published session", async () => {
    const { items } = await repo.listEvents();
    expect(items.map((event) => event.timePrecision)).toEqual([
      "exact_datetime", "multi_day_per_day_hours", "start_time_only", "date_only",
    ]);
    expect(items[1].sessions.map((session) => session.startTimeJst)).toEqual(["10:30:00", "09:00:00"]);
    expect(items[1].sessions.map((session) => session.endTimeJst)).toEqual(["13:30:00", "11:00:00"]);
    expect(items[2].sessions[0].endTimeJst).toBeNull();
    expect(items[3].sessions[0]).toMatchObject({ startTimeJst: null, endTimeJst: null });
    const filtered = await repo.listEvents({ dateFrom: "2026-05-03", dateTo: "2026-05-03" });
    expect(filtered.items).toHaveLength(1);
    expect(filtered.items[0].eventId).toBe(items[1].eventId);
    expect(filtered.items[0].sessions.map((session) => session.dateJst)).toEqual(["2026-05-03"]);
  });

  it("preserves Gold profile, walking-distance rank and RIPPLE comparison semantics", async () => {
    const { items } = await repo.getPedestrianHourlyProfile({ locationId: CAM });
    const profile = (dayType: string, dow: number) => items.find(
      (row) => row.calendarDayType === dayType && row.dayOfWeekIso === dow && row.hourJst === 10,
    );
    expect(items.every((row) => row.isCoreObservationHour)).toBe(true);
    expect(profile("weekday", 1)).toMatchObject({
      validSampleCount: 2, missingSampleCount: 1, zeroSampleCount: 0, totalPassingCount: 40, averagePassingCount: 20,
    });
    expect(profile("weekend_holiday", 7)).toMatchObject({ validSampleCount: 1, missingSampleCount: 0, zeroSampleCount: 1 });
    expect(profile("weekend_holiday", 6)).toMatchObject({
      averagePassingCount: null, totalPassingCount: null, validSampleCount: 0, missingSampleCount: 1,
    });
    const access = await repo.getLocationTramAccess({ cameraLocationId: CAM, maxDistanceMeters: 150 });
    expect(access.notes).toContain(WALKING_NOTE);
    expect(access.items).toHaveLength(1);
    const nearest = access.items[0];
    expect(nearest).toMatchObject({ stopLocationId: STOP, distanceRank: 1 });
    expect(nearest.distanceMeters).toBeCloseTo(111.19508, 5);
    expect(nearest.estimatedWalkMinutes).toBeCloseTo(nearest.distanceMeters / 80, 12);
    const ripple = await repo.getRippleComparison("SYN_EVT_01");
    expect(ripple.items).toMatchObject([
      { deltaCount: 5, deltaRate: 0.5, weatherMatched: true },
      { deltaCount: 20, deltaRate: null },
      { deltaCount: null, deltaRate: null, validHourSlot: false },
      { deltaRate: 0, weatherMatched: false },
    ]);
    expect(ripple.notes).toContain(RIPPLE_NOTE);
    expect(ripple.items.every((row) => row.causalDisclaimer === RIPPLE_NOTE)).toBe(true);
    const matched = await repo.getRippleComparison("SYN_EVT_01", { requireWeatherMatch: true });
    expect(matched.items.map((row) => row.hourJst)).toEqual([10, 11]);
  });

  it("rejects damaged encodings and invalid event comparison windows", () => {
    const provenance: SourceIdentity = {
      source_id: "source", dataset_version: "v1", fetched_at_jst: "2026-06-01T12:00:00+09:00",
      data_classification: "synthetic_fixture",
    };
    const malformed = join(temp, "bad-cp932.csv");
    writeFileSync(malformed, Buffer.from([0x82]));
    expect(() => parsePedestrian(malformed, DAY, { location_id: CAM, supports_attributes: true }, provenance)).toThrow("Invalid CP932");
    const events = readJson<RawEvent[]>(join(DEFAULT_SOURCE, "events.json"));
    events[0].sessions[0].comparisonWindowEndJst = "15:00";
    expect(() => eventRows(events, provenance)).toThrow("Invalid comparison window");
  });

  it("preserves microseconds and rejects rounded integers, null list elements and remote files", async () => {
    const connection = await connect([local]);
    try {
      expect(await select(connection.db, `
        SELECT 9007199254740991::BIGINT AS n, DATE '2026-05-04' AS day, NULL::DOUBLE AS missing,
          TIMESTAMPTZ '1969-12-31 14:59:59.123456+00' AS ts, []::VARCHAR[] AS ids
      `)).toEqual([{ n: 9007199254740991, day: DAY, missing: null, ts: "1969-12-31T23:59:59.123456+09:00", ids: [] }]);
      await expect(select(connection.db, "SELECT 9007199254740992::BIGINT AS n")).rejects.toThrow("Unsafe DuckDB integer");
      await expect(select(connection.db, "SELECT ['valid', NULL]::VARCHAR[] AS ids")).rejects.toThrow("Expected a string");
      await expect(select(connection.db, "SELECT * FROM read_parquet('https://example.invalid/a.parquet')")).rejects.toThrow(
        /disabled|denied|permission|extension/i,
      );
    } finally {
      connection.close();
    }
  });
});
