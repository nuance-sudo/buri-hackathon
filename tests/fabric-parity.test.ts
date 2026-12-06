import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, renameSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { FabricLakehouseSnapshotAdapter } from "../src/adapters/fabric-snapshot.js";
import { buildFixture, exportFabricSnapshot } from "../src/adapters/fixture-builder.js";
import type { SnapshotManifest } from "../src/adapters/ports.js";
import { FABRIC_MANIFEST, connect, copyParquet, readJson, sha256, sqlString, writeJson } from "../src/adapters/storage.js";
import { GOVERNANCE, QUERIES, SCHEMA, VALUES, verifyParity } from "../src/parity/verifier.js";
import type { ParityReport } from "../src/parity/verifier.js";

const root = mkdtempSync(join(tmpdir(), "toyama-parity-"));
const local = join(root, "local");
const fabric = join(root, "fabric");
const targetDates = ["2025-05-01", "2026-05-01", "2026-05-04", "2026-05-11"];
const eventIds = ["SYN_EVT_01", "SYN_EVT_02", "SYN_EVT_03", "SYN_EVT_04"];

beforeAll(async () => {
  await buildFixture(local);
  await exportFabricSnapshot(local, fabric);
});
afterAll(() => rmSync(root, { recursive: true, force: true }));

async function compare(snapshot: string) {
  const lhs = new DuckDBParquetAdapter(local);
  const rhs = new FabricLakehouseSnapshotAdapter(snapshot);
  try {
    return await verifyParity(lhs, rhs, { targetDates, eventIds });
  } finally {
    await Promise.all([lhs.close(), rhs.close()]);
  }
}

async function rewrite(directory: string, manifest: SnapshotManifest, table: string, sql: string) {
  const entry = manifest.tables[table];
  const connection = await connect([directory]);
  try {
    for (const file of Object.keys(entry.files)) {
      const path = join(directory, file);
      const temp = path + ".new";
      await connection.db.run(`CREATE OR REPLACE VIEW original AS SELECT * FROM read_parquet(${sqlString(path)})`);
      await copyParquet(connection.db, sql, temp);
      renameSync(temp, path);
      entry.files[file] = sha256(path);
    }
  } finally {
    connection.close();
  }
}

function runCli(snapshot: string, report: string) {
  return spawnSync(process.execPath, [
    "dist/parity/cli.js", "--local", local, "--fabric", snapshot, "--report", report,
  ], { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 });
}

it("compares a multipart Fabric export and exits zero with a clean JSON report", async () => {
  const report = await compare(fabric);
  expect(report.diffs).toEqual([]);
  expect(report.passed).toBe(true);
  expect(Object.values(report.checks).every(Boolean)).toBe(true);
  const path = join(root, "report.json");
  const result = runCli(fabric, path);
  expect(result.status, result.stderr).toBe(0);
  expect(JSON.parse(result.stdout)).toEqual(report);
  expect(readJson(path)).toEqual(report);
  const repository = new FabricLakehouseSnapshotAdapter(fabric);
  try {
    const descriptions = Object.values(await repository.describeTables());
    expect(descriptions).toHaveLength(12);
    expect(descriptions.every(({ parts }) => Object.keys(parts).length === 2)).toBe(true);
  } finally {
    await repository.close();
  }
}, 20_000);

const ROW_DRIFTS = [
  ["pedestrian-null-as-zero", "fact_pedestrian_hourly",
    "SELECT * REPLACE (coalesce(passing_count, 0) AS passing_count) FROM original",
    VALUES, "NULL differs from numeric zero"],
  ["nine-hour-utc-offset", "fact_pedestrian_hourly",
    "SELECT * REPLACE (observed_at_jst + INTERVAL '9 hour' AS observed_at_jst) FROM original",
    GOVERNANCE, "Timestamp does not align"],
  ["transit-outside-feed", "fact_transit_stop_hourly",
    "SELECT * REPLACE (coalesce(scheduled_departures, 1) AS scheduled_departures) FROM original",
    QUERIES, "getTransitStopHourly"],
  ["missing-holiday-exceptions", "fact_transit_stop_hourly",
    "SELECT * REPLACE (CASE WHEN service_date_jst = DATE '2026-05-04' AND hour_jst = 10 " +
      "THEN 2 ELSE scheduled_departures END AS scheduled_departures) FROM original",
    QUERIES, "getTransitStopHourly"],
  ["duplicate-natural-key", "dim_location", "SELECT * FROM original UNION ALL SELECT * FROM original LIMIT 5",
    SCHEMA, "Duplicate natural primary key"],
  ["swapped-longitude-latitude", "dim_location", "SELECT * REPLACE (longitude AS latitude, latitude AS longitude) FROM original",
    QUERIES, "listLocations"],
  ["zero-baseline-rate-zero", "gold_ripple_event_comparison",
    "SELECT * REPLACE (CASE WHEN baseline_count = 0 THEN 0.0 ELSE delta_rate END AS delta_rate) FROM original",
    VALUES, "Delta rate is undefined"],
  ["zero-baseline-rate-inf", "gold_ripple_event_comparison",
    "SELECT * REPLACE (CASE WHEN baseline_count = 0 THEN 'inf'::DOUBLE ELSE delta_rate END AS delta_rate) FROM original",
    VALUES, "Non-finite value"],
  ["weather-nan", "fact_weather_hourly", "SELECT * REPLACE ('nan'::DOUBLE AS value) FROM original", VALUES, "Non-finite value"],
  ["missing-column", "dim_event", "SELECT * EXCLUDE (venue_location_id) FROM original", SCHEMA, "venue_location_id"],
  ["physical-type", "fact_pedestrian_hourly", "SELECT * REPLACE (passing_count::VARCHAR AS passing_count) FROM original",
    SCHEMA, "Incompatible Parquet physical schema"],
  ["missing-provenance", "dim_dataset_provenance",
    "SELECT * REPLACE (NULL::VARCHAR AS source_url, NULL::VARCHAR AS data_classification) FROM original",
    GOVERNANCE, "Missing provenance field"],
  ["float-null-as-zero", "fact_weather_hourly", "SELECT * REPLACE (coalesce(value, 0.0) AS value) FROM original",
    VALUES, "NULL differs from numeric zero"],
] as const;

it.each(ROW_DRIFTS)("detects %s with valid report JSON", async (name, table, sql, category, expected) => {
  const snapshot = join(root, name);
  cpSync(fabric, snapshot, { recursive: true });
  const path = join(snapshot, FABRIC_MANIFEST);
  const manifest = readJson<SnapshotManifest>(path);
  await rewrite(snapshot, manifest, table, sql);
  writeJson(path, manifest);
  const report = await compare(snapshot);
  expect(report.passed).toBe(false);
  expect(report.checks[category]).toBe(false);
  expect(report.diffs.some((diff) => diff.category === category && `${diff.path} ${diff.message}`.includes(expected))).toBe(true);
  const parsed = JSON.parse(JSON.stringify(report)) as ParityReport;
  expect(parsed).toEqual(report);
  if (name === "weather-nan") expect(JSON.stringify(parsed)).toContain('"NaN"');
  if (name === "zero-baseline-rate-inf") expect(JSON.stringify(parsed)).toContain('"Infinity"');
});

function mutateDelta(manifest: SnapshotManifest, change: { type: string } | { nullable: boolean }) {
  const delta = manifest.tables.fact_pedestrian_hourly.delta;
  if (!delta) throw new Error("Missing test Delta declaration");
  const schema = JSON.parse(delta.schemaString) as { fields: { name: string }[] };
  const field = schema.fields.find((entry) => entry.name === "passing_count");
  if (!field) throw new Error("Missing test Spark field");
  Object.assign(field, change);
  delta.schemaString = JSON.stringify(schema);
}

type ManifestMutation = (manifest: SnapshotManifest, snapshot: string) => void;
const MANIFEST_DRIFTS = [
  ["nullable", SCHEMA, ".nullable", (manifest) => mutateDelta(manifest, { nullable: false })],
  ["spark-type", SCHEMA, ".type", (manifest) => mutateDelta(manifest, { type: "integer" })],
  ["timezone", GOVERNANCE, ".timezone", (manifest) => { manifest.timezone = "UTC"; }],
  ["crs", GOVERNANCE, ".crs", (manifest) => { manifest.crs = "EPSG:3857"; }],
  ["classification", GOVERNANCE, ".data_classification", (manifest) => { Reflect.deleteProperty(manifest, "data_classification"); }],
  ["notes", GOVERNANCE, ".notes", (manifest) => { manifest.notes = []; }],
  ["hash", GOVERNANCE, ".files", (manifest) => {
    const files = manifest.tables.dim_location.files;
    files[Object.keys(files)[0]] = "0".repeat(64);
  }],
  ["table", SCHEMA, "no Parquet parts", (_manifest, snapshot) => rmSync(join(snapshot, "tables/dim_location"), { recursive: true })],
] satisfies [string, keyof ParityReport["checks"], string, ManifestMutation][];

it.each(MANIFEST_DRIFTS)("detects %s drift in the Fabric declaration", async (name, category, expected, mutate) => {
  const snapshot = join(root, name);
  cpSync(fabric, snapshot, { recursive: true });
  const path = join(snapshot, FABRIC_MANIFEST);
  const manifest = readJson<SnapshotManifest>(path);
  mutate(manifest, snapshot);
  writeJson(path, manifest);
  const report = await compare(snapshot);
  expect(report.passed).toBe(false);
  expect(report.checks[category]).toBe(false);
  expect(report.diffs.some((diff) => diff.category === category && `${diff.path} ${diff.message}`.includes(expected))).toBe(true);
});

it("exits one and outputs a detailed report for a changed snapshot", async () => {
  const snapshot = join(root, "bad-cli");
  cpSync(fabric, snapshot, { recursive: true });
  const path = join(snapshot, FABRIC_MANIFEST);
  const manifest = readJson<SnapshotManifest>(path);
  const [, table, sql] = ROW_DRIFTS[0];
  await rewrite(snapshot, manifest, table, sql);
  writeJson(path, manifest);
  const output = join(root, "failure-report.json");
  const result = runCli(snapshot, output);
  expect(result.status, result.stderr).toBe(1);
  const report = readJson<ParityReport>(output);
  expect(JSON.parse(result.stdout)).toEqual(report);
  expect(report.passed).toBe(false);
  expect(report.checks[VALUES]).toBe(false);
});
