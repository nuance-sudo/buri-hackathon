import { execFileSync } from "node:child_process";
import { cpSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { materializeFabricSnapshot, validateGeojsonBundle } from "../src/adapters/fabric-bridge.js";
import type { FabricBridgeInput } from "../src/adapters/fabric-bridge.js";
import { FabricLakehouseSnapshotAdapter } from "../src/adapters/fabric-snapshot.js";
import { buildFixture } from "../src/adapters/fixture-builder.js";
import type { SnapshotManifest } from "../src/adapters/ports.js";
import { FABRIC_MANIFEST, connect, readJson, select, sha256, sqlString, writeJson } from "../src/adapters/storage.js";
import { RIPPLE_NOTE } from "../src/contracts/constants.js";
import { TABLES } from "../src/contracts/schemas.js";
import { buildAnalytics } from "../src/analytics/build.js";
import { verifyParity } from "../src/parity/verifier.js";

const root = mkdtempSync(join(tmpdir(), "toyama-fabric-pipeline-"));
const contracts = join(root, "contracts");
const independent = join(root, "independent");
const local = join(root, "local");
const fabric = join(root, "fabric");
const tablesPath = join(independent, "tables.json");
const dateField = "transit_target_dates";

beforeAll(async () => {
  execFileSync("npm", ["run", "contract:export", "--", "--output", contracts]);
  execFileSync(process.env.PYTHON ?? "python3", [
    "-m", "fabric.toyama_pulse_fabric.pipeline", "--contracts", contracts, "--out", independent, "--repeat", "2",
  ]);
  await Promise.all([materializeFabricSnapshot(tablesPath, fabric), buildFixture(local)]);
}, 20_000);

afterAll(() => rmSync(root, { recursive: true, force: true }));

it("has zero differences between the independent Python and TypeScript snapshots", async () => {
  const lhs = new DuckDBParquetAdapter(local);
  const rhs = new FabricLakehouseSnapshotAdapter(fabric);
  const input = readJson<FabricBridgeInput>(tablesPath);
  try {
    const report = await verifyParity(lhs, rhs, {
      targetDates: input.generation[dateField],
      eventIds: input.tables.dim_event.map((row) => String(row.event_id)).sort(),
    });
    expect(report).toEqual({
      passed: true, diffs: [], checks: { schema: true, governance: true, query_results: true, null_zero_and_finite: true },
    });
    const path = join(root, "parity.json");
    const stdout = execFileSync(process.execPath, [
      "dist/parity/cli.js", "--local", local, "--fabric", fabric, "--report", path,
    ], { encoding: "utf8" });
    expect(JSON.parse(stdout)).toEqual(report);
    expect(readJson(path)).toEqual(report);
    const manifest = readJson<SnapshotManifest>(join(fabric, FABRIC_MANIFEST));
    expect(Object.keys(manifest.tables)).toHaveLength(12);
    for (const [name, table] of Object.entries(manifest.tables)) {
      expect(table.delta?.version).toBe(input.delta_version[name]);
      expect(Object.keys(table.files)).toHaveLength(2);
    }
  } finally {
    await Promise.all([lhs.close(), rhs.close()]);
  }
}, 20_000);

it("validates all GeoJSON layers against the independently materialized snapshot", async () => {
  const input = readJson<FabricBridgeInput>(tablesPath);
  const result = readJson<{ geojson_files: Record<string, { sha256: string; feature_count: number }> }>(
    join(independent, "_pipeline_run_result.json"),
  );
  const rhs = new FabricLakehouseSnapshotAdapter(fabric);
  try {
    // Use tables read from the published Parquet parts for the exported GeoJSON check.
    const tables = { ...input.tables };
    for (const name of ["dim_location", "gold_location_tram_access", "fact_pedestrian_hourly"] as const) {
      tables[name] = await rhs.readTable(name);
    }
    expect(validateGeojsonBundle(fabric, { ...input, tables })).toEqual({
      locations: 8, location_tram_access: 9, pedestrian_summary: 3,
    });
    expect(validateGeojsonBundle(independent)).toEqual(validateGeojsonBundle(fabric));
    for (const [file, item] of Object.entries(result.geojson_files)) {
      expect(sha256(join(fabric, file))).toBe(item.sha256);
    }
  } finally {
    await rhs.close();
  }
});

it("checks the analytics GeoJSON against the independent Python pipeline", async () => {
  const bundle = join(root, "analytics");
  await buildAnalytics(bundle, "v1", "2026-06-02T09:00:00+09:00", "toyama-analytics");
  const input = readJson<FabricBridgeInput>(tablesPath);
  const run = join(bundle, "objects/runs/v1");
  const receipts = readJson<typeof input.bronze_receipt>(join(bundle, "objects/bronze/batches/v1/receipts.json"));
  const key = (row: typeof receipts[number]) => JSON.stringify([row.source_id, row.dataset_version, row.object_path]);
  expect(new Map(receipts.map(r => [key(r), r]))).toEqual(new Map(input.bronze_receipt.map(r => [key(r), r])));
  // Metadata is ordered by source ID in the Parquet export.
  input.tables.dim_dataset_provenance.sort((a, b) => String(a.source_id).localeCompare(String(b.source_id)));
  expect(validateGeojsonBundle(run, input)).toEqual(validateGeojsonBundle(independent));
}, 20_000);

it.each([
  ["locations", "Point must match", (feature: GeoFeature) => feature.geometry.coordinates.reverse()],
  ["location_tram_access", "Invalid tram access distance rank", (feature: GeoFeature) => { feature.properties.distance_rank = 99 }],
  ["pedestrian_summary", "Pedestrian summary feature count", (feature: GeoFeature, layer: { features: GeoFeature[] }) => {
    layer.features.push(feature);
  }],
] as const)("rejects a corrupted %s layer", (name, error, mutate) => {
  const damaged = join(root, `damaged-${name}`);
  cpSync(independent, damaged, { recursive: true });
  const path = join(damaged, "geojson", `${name}.geojson`);
  const layer = readJson<{ features: GeoFeature[] }>(path);
  mutate(layer.features[0], layer);
  writeJson(path, layer);
  expect(() => validateGeojsonBundle(damaged)).toThrow(error);
});

interface GeoFeature { geometry: { coordinates: number[] }; properties: Record<string, number> }

it("checks the shared SQL projections and values using the Stage 1 DuckDB fixture", async () => {
  const input = readJson<FabricBridgeInput>(tablesPath);
  const connection = await connect([local]);
  const names = [
    "gold_pedestrian_hourly_with_weather", "gold_pedestrian_by_hour_dow",
    "gold_location_tram_access", "gold_ripple_event_comparison",
  ];
  const statement = (sql: string) => sql
    .replaceAll("<=>", "IS NOT DISTINCT FROM")
    .replaceAll("raise_error(", "error(")
    .replaceAll(":weather_source", sqlString(input.generation.primary_weather_source_id))
    .replaceAll(":weather_station", sqlString(input.generation.primary_weather_station_id))
    .replaceAll(":ripple_note", sqlString(RIPPLE_NOTE));
  try {
    const { db } = connection;
    for (const name of Object.keys(TABLES).filter((name) => TABLES[name].layer === "silver")) {
      await db.run(`CREATE VIEW ${name} AS SELECT * FROM read_parquet(${sqlString(join(local, name + ".parquet"))})`);
    }
    for (const name of names) {
      let query = readFileSync(join("fabric", "sql", name + ".sql"), "utf8");
      if (name === names[0]) {
        const [weather, projection] = query.split(";\n");
        await db.run(`CREATE VIEW toyama_primary_weather AS ${statement(weather)}`);
        query = projection;
      }
      await db.run(`CREATE VIEW ${name} AS ${statement(query)}`);
      const table = TABLES[name];
      const rows = await select(db, `SELECT * FROM ${name} ORDER BY ${table.primaryKey.join(", ")}`);
      const expected = input.tables[name];
      expect(rows).toHaveLength(expected.length);
      rows.forEach((row, index) => {
        expect(Object.keys(row)).toEqual(table.columns.map((column) => column.name));
        for (const column of table.columns) {
          const value = expected[index][column.name];
          if (column.logicalType === "double" && typeof value === "number") {
            expect(row[column.name]).toBeCloseTo(value, 8);
          } else {
            expect(row[column.name]).toEqual(value);
          }
        }
      });
    }
  } finally {
    connection.close();
  }
});
