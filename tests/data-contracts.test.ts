import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { describe, expect, it } from "vitest";
import { DEFAULT_SOURCE } from "../src/adapters/fixture-builder.js";
import { readJson } from "../src/adapters/storage.js";
import { CRS, TIMEZONE } from "../src/contracts/constants.js";
import { DataClassification } from "../src/contracts/enums.js";
import { BRONZE_RECEIPT, TABLES, TYPE_MAPPINGS, jsonSchema, sparkSchema } from "../src/contracts/schemas.js";

const contracts = [BRONZE_RECEIPT, ...Object.values(TABLES)];
describe("Lakehouse contracts", () => {
  it("covers the Bronze receipt and every Silver and Gold natural key", () => {
    expect(Object.keys(TABLES)).toHaveLength(12);
    expect(contracts.filter(({ layer }) => layer === "silver")).toHaveLength(8);
    expect(contracts.filter(({ layer }) => layer === "gold")).toHaveLength(4);
    for (const contract of contracts) {
      const columns = new Map(contract.columns.map((column) => [column.name, column]));
      expect(columns.size).toBe(contract.columns.length);
      expect(contract.primaryKey.length).toBeGreaterThan(0);
      expect(contract.primaryKey.every((key) => columns.get(key)?.nullable === false)).toBe(true);
      expect(contract.classificationRule).toBeTruthy();
      expect(contract.columns.every((column) => column.description && column.logicalType in TYPE_MAPPINGS)).toBe(true);
      const schema = jsonSchema(contract.name);
      expect(schema["x-primary-key"]).toEqual(contract.primaryKey);
      expect(schema["x-timezone"]).toBe(TIMEZONE);
      expect(schema["x-crs"]).toBe(CRS);
      expect(Object.keys(schema.properties)).toEqual(schema.required);
      expect(schema.required).toEqual([...columns.keys()]);
      expect(schema.additionalProperties).toBe(false);
    }
    expect(TABLES.fact_weather_hourly.primaryKey).toEqual(["source_id", "station_id", "observed_date_jst", "hour_jst", "metric_key"]);
    expect(TABLES.dim_event_session.primaryKey).toEqual(["event_id", "session_date_jst"]);
  });

  it("maps TypeScript, DuckDB, Parquet and Spark types and exports range and enum constraints", () => {
    expect(Object.fromEntries(Object.entries(TYPE_MAPPINGS).map(([name, type]) =>
      [name, [type.tsType, type.duckdb, type.parquet, type.spark]],
    ))).toEqual({
      string: ["string", "VARCHAR", "BYTE_ARRAY (UTF8)", "string"],
      integer: ["number", "INTEGER", "INT32", "integer"],
      long: ["number", "BIGINT", "INT64", "long"],
      double: ["number", "DOUBLE", "DOUBLE", "double"],
      boolean: ["boolean", "BOOLEAN", "BOOLEAN", "boolean"],
      date: ["string", "DATE", "INT32 (DATE)", "date"],
      timestamp_jst: ["string", "TIMESTAMP WITH TIME ZONE", "INT64 (TIMESTAMP_MICROS, UTC)", "timestamp"],
      time_jst: ["string", "VARCHAR", "BYTE_ARRAY (UTF8)", "string"],
      string_list: ["string[]", "VARCHAR[]", "LIST<BYTE_ARRAY (UTF8)>", "array<string>"],
    });
    const { properties } = jsonSchema("fact_pedestrian_hourly");
    expect(properties.passing_count).toMatchObject({ anyOf: [{ minimum: 0 }, { type: "null" }] });
    expect(properties.observed_at_jst).toMatchObject({ format: "date-time" });
    const pattern = new RegExp(String(properties.observed_at_jst.pattern));
    expect("2026-05-04T10:00:00+09:00").toMatch(pattern);
    expect("2026-05-04T01:00:00Z").not.toMatch(pattern);
    expect(properties.data_classification.enum).toEqual(Object.values(DataClassification));
    expect(properties).not.toHaveProperty("coords");
    expect(jsonSchema("dim_location").properties).toMatchObject({
      crs: { const: CRS }, latitude: { minimum: -90, maximum: 90 }, longitude: { minimum: -180, maximum: 180 },
    });
    expect(sparkSchema("dim_event").fields.find((field) => field.name === "nearby_camera_ids")).toEqual({
      name: "nearby_camera_ids", type: { type: "array", elementType: "string", containsNull: false },
      nullable: false, metadata: {},
    });
  });

  it("retains source identity and Bronze acquisition metadata", () => {
    for (const name of ["dim_location", "dim_dataset_provenance", "fact_pedestrian_hourly",
      "fact_transit_stop_hourly", "fact_weather_hourly"]) {
      expect(jsonSchema(name).required).toEqual(expect.arrayContaining([
        "source_id", "dataset_version", "fetched_at_jst", "data_classification",
      ]));
    }
    expect(jsonSchema("dim_dataset_provenance").required).toEqual(expect.arrayContaining([
      "source_url", "license_note", "attribution_text", "content_sha256",
    ]));
    expect(jsonSchema("bronze_receipt").required).toEqual(expect.arrayContaining([
      "object_path", "http_status", "encoding", "content_sha256", "ingestion_options",
    ]));
  });

  it("exports a JSON Schema and a Spark StructType for every table", () => {
    const dir = mkdtempSync(join(tmpdir(), "toyama-contracts-"));
    try {
      const result = spawnSync(process.execPath, ["dist/contracts/export-cli.js", "--output", dir], { encoding: "utf8" });
      expect(result.status, result.stderr).toBe(0);
      expect(readdirSync(dir)).toHaveLength(27);
      expect(readJson(join(dir, "type-mappings.json"))).toEqual(TYPE_MAPPINGS);
      for (const { name } of contracts) {
        expect(readJson(join(dir, name + ".schema.json"))).toEqual(jsonSchema(name));
        expect(readJson(join(dir, name + ".spark.json"))).toEqual(sparkSchema(name));
      }
    } finally {
      rmSync(dir, { force: true, recursive: true });
    }
  });

  it("keeps the integrated text fixture anonymous and free of generated Parquet", () => {
    const real = /富山|総曲輪|西町|市民プラザ|グランドプラザ|北陸銀行|chitetsu|137\.21|36\.69/i;
    for (const entry of readdirSync(DEFAULT_SOURCE, { recursive: true, withFileTypes: true })) {
      if (entry.isDirectory()) continue;
      expect(entry.isFile()).toBe(true);
      const path = join(entry.parentPath, entry.name);
      const cp932 = entry.name.endsWith(".csv") &&
        (path.includes("/pedestrian/") || ["primary.csv", "auxiliary.csv"].includes(entry.name));
      const content = iconv.decode(readFileSync(path), cp932 ? "cp932" : "utf8");
      expect(content).not.toMatch(real);
      expect(entry.name).not.toMatch(real);
      expect(content).not.toMatch(/data\/(samples|reference)|\uFFFD/);
      for (const match of content.matchAll(/https?:\/\/([^/\s"'<>]+)/g)) expect(match[1]).toBe("example.invalid");
      expect(entry.name).not.toMatch(/\.parquet$/i);
    }
  });
});
