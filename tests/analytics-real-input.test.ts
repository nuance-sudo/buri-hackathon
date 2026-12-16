import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import iconv from "iconv-lite";
import { zipSync } from "fflate";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readJson, sha256, writeJson } from "../src/adapters/files.js";
import { DeliverySnapshotAdapter } from "../src/adapters/delivery-repository.js";
import { FileSnapshotObjectStore } from "../src/adapters/local-snapshot-store.js";
import { buildAnalyticsInput } from "../src/analytics/build.js";
import { loadRealInput } from "../src/analytics/real-input.js";
import type { InputFile, RealInputConfig } from "../src/analytics/real-input.js";
import { DataClassification as D } from "../src/contracts/enums.js";
import { TABLES } from "../src/contracts/schemas.js";
import { rangeTargets, saveReceipt } from "../src/passages/receipts.js";

const fixture = fileURLToPath(new URL("../data/fixtures/synthetic/lakehouse/", import.meta.url));
const range = { from: "2026-05-04", to: "2026-05-05" };
const cameras = ["01", "02"].map(location_id => ({ location_id, supports_attributes: true }));
const targets = rangeTargets(range, cameras);
const accepted = { status: "available", http_status: 200 } as const;
const received = "2026-05-06T03:00:00+09:00";
const syntheticOptions = { allowSynthetic: true };

function csv(count: number): Buffer {
  const lines = [
    ["項目", "データ名", ...Array(24).fill("")],
    ["時間", "", ...Array.from({ length: 24 }, (_, h) => `${h}:00`)],
    ["人流", "通行人数", ...Array(24).fill(count)],
  ];
  return iconv.encode(lines.map(row => row.join(",")).join("\r\n"), "cp932");
}

function hashes(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => {
    const path = join(item.parentPath, item.name);
    return [relative(root, path), sha256(path)];
  }).sort();
}

describe("explicit analytics inputs from an existing acquisition ledger", () => {
  let root: string;
  let ledger: string;
  let configPath: string;
  let config: RealInputConfig;
  const source = (path: string, sourceId: string): InputFile => ({
    path: relative(root, path), sha256: sha256(path), sourceId, datasetVersion: "fixture-v1",
    fetchedAtJst: "2026-06-01T12:00:00+09:00", sourceName: `Anonymous ${sourceId}`,
    sourceUrl: `https://example.invalid/${sourceId}`, licenseNote: "Anonymous synthetic test data",
    attributionText: "Anonymous fixture", dataClassification: D.SYNTHETIC_FIXTURE,
  });
  const saveConfig = () => writeJson(configPath, config);
  const load = () => { saveConfig(); return loadRealInput(configPath, syntheticOptions); };

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "analytics-existing-input-"));
    ledger = join(root, "ledger");
    mkdirSync(ledger);
    configPath = join(root, "input.json");
    const locations: Record<string, unknown>[] = readJson<Record<string, unknown>[]>(join(fixture, "locations.json"))
      .map(row => ({ ...row, location_id: row.location_id === "SYN_CAM_01" ? "01"
        : row.location_id === "SYN_CAM_02" ? "02" : row.location_id }));
    // Numeric camera IDs exercise the real ledger path format; all values and output remain explicitly synthetic.
    locations.find(row => row.location_id === "02")!.supports_attributes = true;
    writeJson(join(root, "locations.json"), locations);
    writeJson(join(root, "calendar.json"), { dates: [range.from, range.to], national_holidays: [range.from] });
    config = { format: "toyama-analytics-input-v1", mode: "synthetic", range, cameraIds: ["01", "02"],
      asOfJst: "2026-06-02T00:00:00+09:00", recordedAtJst: "2026-06-02T00:01:00+09:00", passagesRoot: "ledger",
      locations: source(join(root, "locations.json"), "locations"), calendar: source(join(root, "calendar.json"), "clock") };
    saveReceipt(ledger, targets[0], accepted, received, csv(0));
    saveReceipt(ledger, targets[1], { status: "not_found", http_status: 404 }, received);
    saveReceipt(ledger, targets[2], accepted, received, csv(3));
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("keeps zeros, 404s, and unacquired days distinct without modifying the existing ledger", () => {
    const before = hashes(ledger);
    const input = load();
    expect(hashes(ledger)).toEqual(before);
    expect(Object.keys(input.rows).sort()).toEqual(Object.values(TABLES).filter(t => t.layer === "silver").map(t => t.name).sort());
    expect(input.rows.fact_pedestrian_hourly).toHaveLength(72);
    expect(input.rows.fact_pedestrian_hourly[0]).toMatchObject({ passing_count: 0, quality_flag: "all_zero_unannotated" });
    expect(input.rows.fact_pedestrian_hourly[24]).toMatchObject({ passing_count: null, quality_flag: "missing_source_file" });
    expect(input.report.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ domain: "pedestrian", date: range.from, locationId: "02", reason: "not_found", missingSlots: 24 }),
      expect.objectContaining({ domain: "pedestrian", date: range.to, locationId: "02", reason: "not_acquired", missingSlots: 24 }),
      expect.objectContaining({ domain: "weather", reason: "input_not_supplied" }),
      expect.objectContaining({ domain: "transit", reason: "input_not_supplied" }),
      expect.objectContaining({ domain: "events", reason: "input_not_supplied" }),
    ]));
    expect(input.rows.fact_weather_hourly).toEqual([]);
    expect(input.rows.fact_transit_stop_hourly).toEqual([]);
    expect(input.rows.dim_event).toEqual([]);
    expect(input.dataClassification).toEqual([D.SYNTHETIC_FIXTURE]);
    for (const row of input.rows.dim_dataset_provenance) expect(row.data_classification).toBe(D.SYNTHETIC_FIXTURE);
    const originalKeys = new Set(input.originals.map(original => original.key));
    const originalHashes = new Set(input.originals.map(original => original.sha256));
    for (const provenance of input.rows.dim_dataset_provenance) expect(originalHashes.has(String(provenance.content_sha256))).toBe(true);
    for (const receipt of input.receipts.filter(row => row.source_id === "passages")) {
      const options = JSON.parse(String(receipt.ingestion_options));
      expect(originalKeys.has(options.receiptObjectKey)).toBe(true);
      expect(originalKeys.has(String(receipt.object_path))).toBe(true);
    }
    config.asOfJst = "2026-06-02T09:00:00+09:00";
    expect(load().report.inputFingerprint).toBe(input.report.inputFingerprint);
  });

  it("selects late arrivals and corrections at the cutoff, retaining a valid version after a failed refresh", () => {
    const initial = load();
    saveReceipt(ledger, targets[1], accepted, "2026-06-02T03:00:00+09:00", csv(5));
    saveReceipt(ledger, targets[2], accepted, "2026-06-02T03:00:00+09:00", csv(9));
    saveReceipt(ledger, targets[2], { status: "not_found", http_status: 404 }, "2026-06-02T04:00:00+09:00");
    expect(load().report.inputFingerprint).toBe(initial.report.inputFingerprint);
    config.asOfJst = "2026-06-02T05:00:00+09:00";
    const updated = load();
    expect(updated.report.inputFingerprint).not.toBe(initial.report.inputFingerprint);
    expect(updated.rows.fact_pedestrian_hourly.find(row => row.location_id === "02")?.passing_count).toBe(5);
    expect(updated.rows.fact_pedestrian_hourly.find(row => row.observed_date_jst === range.to)?.passing_count).toBe(9);
    expect(updated.report.selection).toEqual(expect.arrayContaining([
      expect.objectContaining({ date: range.from, locationId: "02", arrivalsAfter404: 1 }),
      expect.objectContaining({ date: range.to, locationId: "01", corrections: 1, latestStatus: "not_found" }),
    ]));
    const unchanged = updated.report.inputFingerprint;
    saveReceipt(ledger, targets[2], accepted, "2026-06-02T06:00:00+09:00", csv(9));
    config.asOfJst = "2026-06-02T07:00:00+09:00";
    expect(load().report.inputFingerprint).toBe(unchanged);
  });

  it("requires explicit synthetic opt-in and rejects mixed source classifications", () => {
    saveConfig();
    expect(() => loadRealInput(configPath)).toThrow("Synthetic input requires");
    config.mode = "real";
    expect(load).toThrow("Unexpected location classification");
    config.mode = "synthetic";
    config.calendar.dataClassification = D.ADMINISTRATIVE_PLAN;
    expect(load).toThrow("Unexpected calendar classification");
  });

  it("rejects damaged originals, unknown cameras, incomplete calendars, and sources acquired after cutoff", () => {
    config.cameraIds = ["27"];
    expect(load).toThrow("Unknown or invalid camera");
    config.cameraIds = ["01", "02"];
    config.calendar.fetchedAtJst = "2026-06-03T12:00:00+09:00";
    expect(load).toThrow("Input acquired after asOfJst");
    config.calendar.fetchedAtJst = "2026-06-01T12:00:00+09:00";
    writeJson(join(root, "calendar.json"), { dates: [range.from], national_holidays: [] });
    config.calendar.sha256 = sha256(join(root, "calendar.json"));
    expect(load).toThrow("Calendar does not cover");
    writeJson(join(root, "calendar.json"), { dates: [range.from, range.to], national_holidays: [] });
    config.calendar.sha256 = sha256(join(root, "calendar.json"));
    const firstOriginal = join(ledger, "bronze", "originals", readdirSync(join(ledger, "bronze", "originals"))[0]);
    writeFileSync(firstOriginal, "damaged");
    expect(load).toThrow("Input SHA-256 mismatch");
  });

  const addOptionalInputs = () => {
    const feedDirectory = join(fixture, "transit", "regular");
    const files = Object.fromEntries(readdirSync(feedDirectory).filter(name => name.endsWith(".txt"))
      .map(name => [name, readFileSync(join(feedDirectory, name))]));
    writeFileSync(join(root, "feed.zip"), zipSync(files));
    writeFileSync(join(root, "weather.csv"), readFileSync(join(fixture, "weather", "primary.csv")));
    const events = readJson<Record<string, unknown>[]>(join(fixture, "events.json"));
    const serialized = JSON.stringify(events).replaceAll("SYN_CAM_01", "01").replaceAll("SYN_CAM_02", "02");
    writeFileSync(join(root, "events.json"), serialized);
    config.weather = [{ format: "obsdl", stationId: "SYN_WEATHER", file: source(join(root, "weather.csv"), "weather-primary") }];
    config.transit = [{ uid: "synthetic-regular", file: source(join(root, "feed.zip"), "schedule-regular") }];
    config.events = source(join(root, "events.json"), "events");
  };

  it("normalizes optional local obsdl, GTFS and event inputs and rejects overlapping weather keys", () => {
    addOptionalInputs();
    const input = load();
    expect(input.generation.primary_weather_source_id).toBe("weather-primary");
    expect(input.generation.primary_weather_station_id).toBe("SYN_WEATHER");
    expect(input.rows.fact_weather_hourly.length).toBeGreaterThan(0);
    expect(input.rows.fact_transit_stop_hourly).toHaveLength(2 * 3 * 24);
    expect(input.rows.fact_transit_stop_hourly.every(row => row.validity_status === "valid")).toBe(true);
    expect(input.rows.dim_event.length).toBeGreaterThan(0);
    expect(input.report.gaps).toEqual(expect.arrayContaining([
      expect.objectContaining({ reason: "baseline_outside_range" }),
      expect.objectContaining({ reason: "catalog_not_exhaustive" }),
    ]));
    config.weather!.push({ ...config.weather![0], file: { ...config.weather![0].file, datasetVersion: "fixture-v2" } });
    expect(load).toThrow("Duplicate primary key in fact_weather_hourly");
  });

  it("keeps the selected GTFS feed when equal-start UIDs have different punctuation", () => {
    addOptionalInputs();
    const directory = join(fixture, "transit", "regular");
    const files = Object.fromEntries(readdirSync(directory).filter(name => name.endsWith(".txt"))
      .map(name => [name, Buffer.from(readFileSync(join(directory, name), "utf-8").replaceAll("SYN_STOP_", "OTHER_STOP_"))]));
    writeFileSync(join(root, "other-feed.zip"), zipSync(files));
    config.transit = [
      { uid: "feed-a", file: source(join(root, "feed.zip"), "schedule-hyphen") },
      { uid: "feed_a", file: source(join(root, "other-feed.zip"), "schedule-underscore") },
    ];
    const input = load();
    const transit = input.rows.fact_transit_stop_hourly;
    expect(input.generation.transit_feeds[0].uid).toBe("feed-a");
    expect(transit).toHaveLength(2 * 3 * 24);
    expect([...new Set(transit.map(row => row.feed_uid))]).toEqual(["feed-a"]);
    expect([...new Set(transit.map(row => row.source_id))]).toEqual(["schedule-hyphen"]);
    expect(transit.every(row => String(row.stop_id).startsWith("SYN_STOP_"))).toBe(true);
    expect(transit.some(row => Number(row.scheduled_departures) > 0)).toBe(true);
  });

  it("records invalid GTFS periods as gaps without extending schedules or inventing zero services", () => {
    addOptionalInputs();
    config.transit![0].file.path = relative(root, join(root, "feed.zip"));
    const directory = join(fixture, "transit", "special");
    const files = Object.fromEntries(readdirSync(directory).filter(name => name.endsWith(".txt"))
      .map(name => [name, readFileSync(join(directory, name))]));
    // An explicitly synthetic validity change keeps all schedule inputs anonymous.
    files["feed_info.txt"] = Buffer.from(files["feed_info.txt"].toString().replace("20260501,20260506", "20260601,20260606"));
    writeFileSync(join(root, "feed.zip"), zipSync(files));
    config.transit![0].file.sha256 = sha256(join(root, "feed.zip"));
    const input = load();
    expect(input.rows.fact_transit_stop_hourly).toEqual([]);
    expect(input.report.gaps.filter(gap => gap.domain === "transit")).toEqual([
      { domain: "transit", date: range.from, reason: "no_valid_feed" },
      { domain: "transit", date: range.to, reason: "no_valid_feed" },
    ]);
  });

  it("builds and reuses a fully checked 12-table bundle with missing optional sources", async () => {
    const before = hashes(ledger);
    const input = load();
    const output = join(root, "bundle");
    const build = () => buildAnalyticsInput(output, "existing_synthetic_v1", "2026-06-02T09:00:00+09:00", "test-analytics", input);
    const first = await build();
    expect(await build()).toEqual(first);
    const report = readJson<{ data_classification: string[]; inputFingerprint: string; tables: Record<string, unknown> }>(
      join(output, "objects/runs/existing_synthetic_v1/manifest.json"));
    expect(Object.keys(report.tables)).toHaveLength(12);
    expect(report.data_classification).toEqual([D.SYNTHETIC_FIXTURE]);
    expect(report.inputFingerprint).toBe(input.report.inputFingerprint);
    for (const original of input.originals) expect(sha256(join(output, "objects", original.key))).toBe(original.sha256);
    const published = await DeliverySnapshotAdapter.load(new FileSnapshotObjectStore(join(output, "objects")), "existing_synthetic_v1");
    expect((await published.readTable("fact_pedestrian_hourly")).filter(row => row.passing_count === 0)).toHaveLength(24);
    expect((await published.readTable("fact_pedestrian_hourly")).filter(row => row.passing_count === null)).toHaveLength(24);
    expect(await published.readTable("fact_weather_hourly")).toEqual([]);
    const weatherJoin = await published.readTable("gold_pedestrian_hourly_with_weather");
    const provenance = await published.readTable("dim_dataset_provenance");
    expect(weatherJoin.length).toBeGreaterThan(0);
    for (const row of weatherJoin) {
      expect(row.weather_station_id).toBe("not_supplied");
      expect(row.weather_source_id).toBe("analytics-input-selection");
      expect(provenance.find(source => source.source_id === row.weather_source_id)?.notes)
        .toContain("Weather input was not supplied");
      for (const field of ["air_temperature_c", "precipitation_mm", "sunshine_hours", "precipitation_phenomenon_absent"]) {
        expect(row[field]).toBeNull();
      }
    }
    expect(hashes(ledger)).toEqual(before);
  }, 30_000);

  it("keeps microsecond acquisition times in the ledger, truncates delivered timestamps to milliseconds, and leaves Silver unpartitioned", async () => {
    config.calendar.fetchedAtJst = "2026-06-01T12:00:00.123987+09:00";
    const input = load();
    const output = join(root, "precision-bundle");
    await buildAnalyticsInput(output, "precision_synthetic_v1", "2026-06-02T09:00:00+09:00", "test-analytics", input);
    const receipts = readJson<Record<string, unknown>[]>(
      join(output, "objects/bronze/batches/precision_synthetic_v1/receipts.json"));
    expect(receipts.find(row => row.source_id === "clock")?.fetched_at_jst).toBe(config.calendar.fetchedAtJst);
    const published = await DeliverySnapshotAdapter.load(new FileSnapshotObjectStore(join(output, "objects")), "precision_synthetic_v1");
    const delivered = await published.readTable("dim_dataset_provenance");
    expect(delivered.find(row => row.source_id === "clock")?.fetched_at_jst).toBe("2026-06-01T12:00:00.123000+09:00");
    const plan = readJson<{ silver: { PartitionKeys?: unknown[] }[] }>(join(output, "plan.json"));
    expect(plan.silver).toHaveLength(8);
    for (const table of plan.silver) expect(table.PartitionKeys).toEqual([]);
  }, 30_000);
});
