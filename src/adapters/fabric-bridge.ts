import assert from "node:assert/strict";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE } from "../contracts/constants.js";
import { DataClassification, LocationType } from "../contracts/enums.js";
import { BRONZE_RECEIPT, TABLES, sparkSchema } from "../contracts/schemas.js";
import type { TableContract } from "../contracts/schemas.js";
import { createTable, publish, tableEntry, upsert } from "./fixture-builder.js";
import type { SnapshotManifest, SnapshotMetadata } from "./ports.js";
import { FABRIC_MANIFEST, connect, copyParquet, readJson, sha256, writeJson } from "./storage.js";
import type { Row } from "./storage.js";

export interface FabricBridgeInput extends Omit<SnapshotMetadata, "format"> {
  tables: Record<string, Row[]>;
  bronze_receipt: Row[];
  delta_version: Record<string, number>;
}

const GEOJSON_PATHS = {
  locations: "geojson/locations.geojson",
  location_tram_access: "geojson/location_tram_access.geojson",
  pedestrian_summary: "geojson/pedestrian_summary.geojson",
} as const;

type Layer = keyof typeof GEOJSON_PATHS;
type Coordinate = [number, number];
interface Feature {
  type: "Feature";
  geometry: { type: "Point" | "LineString"; coordinates: Coordinate | [Coordinate, Coordinate] };
  properties: Row;
}
type GeoMetadata = Pick<SnapshotMetadata, "schema_version" | "timezone" | "crs" | "data_classification" | "notes">
  & { provenance: Row[] };
interface Collection {
  type: "FeatureCollection";
  metadata: GeoMetadata;
  features: Feature[];
}

const classifications = new Set<unknown>(Object.values(DataClassification));
const locationTypes = new Set<unknown>(Object.values(LocationType));
const numeric = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const natural = (value: unknown): value is number => numeric(value) && Number.isSafeInteger(value) && value >= 0;
const close = (actual: unknown, expected: number) => numeric(actual) && Math.abs(actual - expected) <= 1e-8;

function assertUnique(table: TableContract, rows: Row[]) {
  const keys = new Set<string>();
  for (const row of rows) {
    assert.equal(Object.keys(row).length, table.columns.length, `${table.name}: unexpected columns`);
    for (const { name, nullable, logicalType, constant, enum: values, minimum, maximum } of table.columns) {
      assert(Object.hasOwn(row, name), `${table.name}: missing ${name}`);
      const value = row[name];
      if (value === null && nullable) continue;
      const valid = logicalType === "double" ? numeric(value)
        : logicalType === "integer" ? numeric(value) && Number.isInteger(value) && value >= -2147483648 && value <= 2147483647
          : logicalType === "long" ? numeric(value) && Number.isSafeInteger(value)
            : logicalType === "boolean" ? typeof value === "boolean"
              : logicalType === "string_list" ? Array.isArray(value) && value.every((item) => typeof item === "string")
                : typeof value === "string";
      assert(valid && (constant === undefined || value === constant)
        && (values === undefined || Object.values(values).some((item) => item === value))
        && (minimum === undefined || (numeric(value) && value >= minimum))
        && (maximum === undefined || (numeric(value) && value <= maximum)),
      `${table.name}: invalid ${name}`);
      if (logicalType === "timestamp_jst") assert(/T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?\+09:00$/.test(String(value)));
      if (logicalType === "date") assert(/^\d{4}-\d{2}-\d{2}$/.test(String(value)));
      if (logicalType === "time_jst") assert(/^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(String(value)));
    }
    if (table.allowedClassifications.length > 0) {
      assert(table.allowedClassifications.some((value) => value === row.data_classification),
        `${table.name}: invalid data classification`);
    }
    const key = JSON.stringify(table.primaryKey.map((name) => row[name]));
    assert(!keys.has(key), `${table.name}: duplicate natural key ${key}`);
    keys.add(key);
  }
}

function assertMetadata(metadata: Omit<GeoMetadata, "provenance">) {
  assert.equal(metadata.schema_version, SCHEMA_VERSION);
  assert.equal(metadata.timezone, TIMEZONE);
  assert.equal(metadata.crs, CRS);
  assert.deepEqual(metadata.notes, GOVERNANCE_NOTES);
  const classes = Array.isArray(metadata.data_classification)
    ? metadata.data_classification : [metadata.data_classification];
  assert(classes.length > 0 && classes.every((value) => classifications.has(value)), "Invalid metadata classification");
}

function assertCoordinate(value: unknown): asserts value is Coordinate {
  assert(Array.isArray(value) && value.length === 2 && numeric(value[0]) && Math.abs(value[0]) <= 180
    && numeric(value[1]) && Math.abs(value[1]) <= 90, "Expected WGS84 [longitude, latitude]");
}

function readCollection(path: string, geometry: Feature["geometry"]["type"]): Collection {
  const collection = readJson<Collection>(path);
  assert.equal(collection.type, "FeatureCollection");
  assert(!Object.hasOwn(collection, "crs"), "RFC 7946 places reference information in metadata");
  assertMetadata(collection.metadata);
  assertUnique(TABLES.dim_dataset_provenance, collection.metadata.provenance);
  assert(collection.metadata.provenance.length > 0 && collection.metadata.provenance.every(
    (row) => typeof row.content_sha256 === "string" && /^[a-f0-9]{64}$/.test(row.content_sha256),
  ), "Invalid GeoJSON provenance");
  assert(Array.isArray(collection.features));
  for (const feature of collection.features) {
    assert.equal(feature.type, "Feature");
    assert.equal(feature.geometry.type, geometry);
    if (geometry === "Point") {
      assertCoordinate(feature.geometry.coordinates);
    } else {
      assert.equal(feature.geometry.coordinates.length, 2, "Expected a two-position LineString");
      for (const point of feature.geometry.coordinates) assertCoordinate(point);
    }
    assert(classifications.has(feature.properties.data_classification), "Invalid feature classification");
    const classes = [collection.metadata.data_classification].flat();
    assert(classes.some((value) => value === feature.properties.data_classification), "Feature classification missing from metadata");
  }
  return collection;
}

function distanceBetween(camera: Coordinate, stop: Coordinate) {
  const radians = (degrees: number) => degrees * Math.PI / 180;
  const haversine = Math.sin(radians(stop[1] - camera[1]) / 2) ** 2
    + Math.cos(radians(camera[1])) * Math.cos(radians(stop[1])) * Math.sin(radians(stop[0] - camera[0]) / 2) ** 2;
  return 2 * 6371008.8 * Math.asin(Math.sqrt(Math.min(1, haversine)));
}

function propertiesByKey(features: Feature[], table: TableContract, expected: Row[]) {
  assert.equal(features.length, expected.length, `${table.name}: GeoJSON feature count`);
  const byKey = new Map(expected.map((row) => [JSON.stringify(table.primaryKey.map((key) => row[key])), row]));
  for (const { properties } of features) {
    const key = JSON.stringify(table.primaryKey.map((name) => properties[name]));
    assert.deepEqual(properties, byKey.get(key), `${table.name}: GeoJSON properties at ${key}`);
    byKey.delete(key);
  }
  assert.equal(byKey.size, 0, `${table.name}: missing GeoJSON features`);
}

function validateAccess(features: Feature[], cameras: Map<Row[string], Feature>, stops: Map<Row[string], Feature>) {
  assertUnique(TABLES.gold_location_tram_access, features.map((feature) => feature.properties));
  assert.equal(features.length, cameras.size * stops.size, "Tram access feature count");
  const groups = new Map<Row[string], Row[]>();
  for (const feature of features) {
    const row = feature.properties;
    const camera = cameras.get(row.camera_location_id);
    const stop = stops.get(row.stop_location_id);
    assert(camera && stop, "Tram access endpoints must reference a camera and a stop");
    const from = camera.geometry.coordinates as Coordinate;
    const to = stop.geometry.coordinates as Coordinate;
    assert.deepEqual(feature.geometry.coordinates, [from, to], "LineString must use camera and stop [longitude, latitude]");
    const distance = distanceBetween(from, to);
    assert(close(row.distance_meters, distance) && close(row.estimated_walk_minutes, distance / 80), "Invalid tram access distance");
    const group = groups.get(row.camera_location_id) ?? [];
    group.push(row);
    groups.set(row.camera_location_id, group);
  }
  for (const group of groups.values()) {
    group.sort((a, b) => Number(a.distance_meters) - Number(b.distance_meters)
      || (String(a.stop_location_id) < String(b.stop_location_id) ? -1 : 1));
    group.forEach((row, index) => assert.equal(row.distance_rank, index + 1, "Invalid tram access distance rank"));
  }
}

function validateSummaries(features: Feature[], cameras: Map<Row[string], Feature>, snapshot?: FabricBridgeInput) {
  assert.equal(features.length, cameras.size, "Pedestrian summary feature count");
  const remaining = new Map(cameras);
  const passages = new Map<Row[string], Row[]>();
  for (const row of snapshot?.tables.fact_pedestrian_hourly ?? []) {
    const group = passages.get(row.location_id) ?? [];
    group.push(row);
    passages.set(row.location_id, group);
  }
  const summaryKeys = ["location_id", "display_name", "coordinate_precision", "valid_sample_count",
    "missing_sample_count", "zero_sample_count", "total_passing_count", "average_passing_count",
    "latest_observed_date_jst", "data_classification"].sort();
  for (const feature of features) {
    const row = feature.properties;
    assert.deepEqual(Object.keys(row).sort(), summaryKeys, "Pedestrian summary fields");
    const camera = remaining.get(row.location_id);
    assert(camera, "Pedestrian summary must reference each camera once");
    remaining.delete(row.location_id);
    assert.deepEqual(feature.geometry.coordinates, camera.geometry.coordinates, "Pedestrian summary coordinate");
    assert.equal(row.display_name, camera.properties.display_name);
    assert.equal(row.coordinate_precision, camera.properties.coordinate_precision);
    const { valid_sample_count: valid, missing_sample_count: missing, zero_sample_count: zero,
      total_passing_count: total, average_passing_count: average, latest_observed_date_jst: latest } = row;
    assert(natural(valid) && natural(missing) && natural(zero) && zero <= valid, "Invalid pedestrian sample counts");
    if (valid === 0) {
      assert(total === null && average === null && latest === null, "All-missing summary must use null aggregates");
    } else {
      assert(natural(total) && close(average, total / valid) && typeof latest === "string"
        && /^\d{4}-\d{2}-\d{2}$/.test(latest), "Invalid pedestrian aggregates");
    }
    if (snapshot) {
      const rows = passages.get(row.location_id) ?? [];
      const observed = rows.filter((item) => item.passing_count !== null);
      assert.equal(valid, observed.length);
      assert.equal(missing, rows.length - observed.length);
      assert.equal(zero, observed.filter((item) => item.passing_count === 0).length);
      assert.equal(total, valid ? observed.reduce((sum, item) => sum + Number(item.passing_count), 0) : null);
      assert.equal(latest, observed.map((item) => String(item.observed_date_jst)).sort().at(-1) ?? null);
      assert.equal(row.data_classification, rows[0]?.data_classification ?? camera.properties.data_classification);
    }
  }
}

export function validateGeojsonBundle(directory: string, expected?: FabricBridgeInput): Record<Layer, number> {
  const tablesFile = join(directory, "tables.json");
  const snapshot = expected ?? (existsSync(tablesFile) ? readJson<FabricBridgeInput>(tablesFile) : undefined);
  const locations = readCollection(join(directory, GEOJSON_PATHS.locations), "Point");
  const access = readCollection(join(directory, GEOJSON_PATHS.location_tram_access), "LineString");
  const summary = readCollection(join(directory, GEOJSON_PATHS.pedestrian_summary), "Point");
  assert.deepEqual(access.metadata, locations.metadata);
  assert.deepEqual(summary.metadata, locations.metadata);
  assertUnique(TABLES.dim_location, locations.features.map((feature) => feature.properties));
  const cameras = new Map<Row[string], Feature>();
  const stops = new Map<Row[string], Feature>();
  for (const feature of locations.features) {
    const row = feature.properties;
    assert(locationTypes.has(row.location_type));
    assert.equal(row.crs, CRS);
    assert.deepEqual(feature.geometry.coordinates, [row.longitude, row.latitude], "Point must match [longitude, latitude]");
    if (row.location_type === LocationType.CAMERA) cameras.set(row.location_id, feature);
    if (row.location_type === LocationType.TRAM_STOP) stops.set(row.location_id, feature);
  }
  validateAccess(access.features, cameras, stops);
  validateSummaries(summary.features, cameras, snapshot);
  if (snapshot) {
    assert.deepEqual(locations.metadata, {
      schema_version: snapshot.schema_version, timezone: snapshot.timezone, crs: snapshot.crs,
      data_classification: snapshot.data_classification, notes: snapshot.notes,
      provenance: snapshot.tables.dim_dataset_provenance,
    });
    propertiesByKey(locations.features, TABLES.dim_location, snapshot.tables.dim_location);
    propertiesByKey(access.features, TABLES.gold_location_tram_access, snapshot.tables.gold_location_tram_access);
  }
  return { locations: locations.features.length, location_tram_access: access.features.length,
    pedestrian_summary: summary.features.length };
}

export async function materializeFabricSnapshot(tablesPath: string, output: string, { parts = 2 } = {}): Promise<string> {
  assert(Number.isSafeInteger(parts) && parts > 0, "parts must be a positive integer");
  const input = readJson<FabricBridgeInput>(tablesPath);
  const directory = dirname(tablesPath);
  assertMetadata(input);
  assert.deepEqual(Object.keys(input.tables).sort(), Object.keys(TABLES).sort(), "Unexpected snapshot table set");
  assertUnique(BRONZE_RECEIPT, input.bronze_receipt);
  validateGeojsonBundle(directory, input);
  return publish(output, FABRIC_MANIFEST, async (staging) => {
    const connection = await connect([staging]);
    const { db } = connection;
    const tables: SnapshotManifest["tables"] = {};
    try {
      for (const table of Object.values(TABLES)) {
        const rows = input.tables[table.name];
        const version = input.delta_version[table.name];
        assert(natural(version), `${table.name}: invalid Delta version`);
        assertUnique(table, rows);
        await createTable(db, table);
        await upsert(db, table, rows);
        const dir = join(staging, "tables", table.name);
        mkdirSync(dir, { recursive: true });
        const order = table.primaryKey.join(", ");
        const partsCount = Math.min(parts, Math.max(1, rows.length));
        const paths: string[] = [];
        for (let part = 0; part < partsCount; part++) {
          const path = join(dir, `part-${String(part).padStart(5, "0")}-snapshot.parquet`);
          const start = Math.floor(part * rows.length / partsCount);
          const end = Math.floor((part + 1) * rows.length / partsCount);
          await copyParquet(db, `SELECT * FROM ${table.name} ORDER BY ${order} LIMIT ${end - start} OFFSET ${start}`, path);
          paths.push(path);
        }
        tables[table.name] = {
          ...tableEntry(table, paths, staging, rows.length),
          delta: { version, schemaString: JSON.stringify(sparkSchema(table.name)) },
        };
      }
      mkdirSync(join(staging, "geojson"));
      for (const file of Object.values(GEOJSON_PATHS)) copyFileSync(join(directory, file), join(staging, file));
      const bronzePath = "bronze_receipt.json";
      writeJson(join(staging, bronzePath), input.bronze_receipt);
      const files = Object.fromEntries([...Object.values(GEOJSON_PATHS), bronzePath]
        .map((file) => [file, sha256(join(staging, file))]));
      return {
        format: "fabric-lakehouse-parquet", schema_version: input.schema_version, timezone: input.timezone,
        crs: input.crs, data_classification: input.data_classification, notes: input.notes,
        generation: input.generation, tables, files,
      };
    } finally {
      connection.close();
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values: { input, output, parts, "validate-geojson": geojson } } = parseArgs({
      options: { input: { type: "string" }, output: { type: "string" }, parts: { type: "string" },
        "validate-geojson": { type: "string" } },
    });
    if (geojson) console.log(JSON.stringify(validateGeojsonBundle(geojson)));
    else {
      if (!input || !output) throw new Error("Usage: fabric:materialize --input <tables.json> --output <dir> [--parts N]");
      console.log(await materializeFabricSnapshot(input, output, { parts: parts === undefined ? 2 : Number(parts) }));
    }
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
