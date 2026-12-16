import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { deepStrictEqual } from "node:assert";
import { DEFAULT_SOURCE, silverRows, createTable, tableEntry, upsert } from "../adapters/fixture-builder.js";
import { DuckDBParquetAdapter } from "../adapters/duckdb-local.js";
import { exportDeliverySnapshot } from "../adapters/delivery-snapshot.js";
import { LOCAL_MANIFEST, connect, select, sha256, sqlString, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import type { SnapshotManifest } from "../adapters/ports.js";
import { CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE } from "../contracts/constants.js";
import { DataClassification } from "../contracts/enums.js";
import { TABLES } from "../contracts/schemas.js";
import { analyticsPlan } from "./catalog.js";
import { exportLayers } from "./geojson.js";
import { goldQueries } from "./queries.js";
import { loadRealInput } from "./real-input.js";

type SilverInput = Pick<ReturnType<typeof silverRows>, "rows" | "generation">;
type RealInput = ReturnType<typeof loadRealInput>;

interface BuildInput extends SilverInput {
  dataClassification: SnapshotManifest["data_classification"];
}

function copy(root: string, key: string, source: string) {
  const path = join(root, key);
  mkdirSync(dirname(path), { recursive: true });
  copyFileSync(source, path);
}

function bronze(source: string, root: string, input: ReturnType<typeof silverRows>, version: string) {
  const receipts = [];
  for (const identity of input.rows.dim_dataset_provenance) {
    const { source_id, source_url, dataset_version, fetched_at_jst, data_classification } = identity;
    for (const [path, present] of input.inventories.get(String(source_id)) ?? []) {
      const file = join(source, path);
      const hash = present ? sha256(file) : null;
      if (hash) copy(root, `bronze/originals/${hash}`, file);
      receipts.push({ source_id, source_url, dataset_version, fetched_at_jst, data_classification,
        object_path: path, content_sha256: hash, http_status: present ? 200 : 404,
        encoding: path.endsWith(".csv") ? "cp932" : "utf-8", ingestion_options: "{}" });
    }
  }
  const ledger = join(root, "bronze", "batches", version);
  mkdirSync(ledger, { recursive: true });
  writeJson(join(ledger, "receipts.json"), receipts);
  for (const file of ["sources.json", "pedestrian/receipts.json"]) {
    copy(ledger, file, join(source, file));
  }
}

async function materialize(directory: string, input: BuildInput) {
  const { generation, rows } = input;
  const manifest: SnapshotManifest = {
    format: "duckdb-parquet", schema_version: SCHEMA_VERSION, timezone: TIMEZONE, crs: CRS,
    notes: [...GOVERNANCE_NOTES], data_classification: input.dataClassification, generation, tables: {},
  };
  const connection = await connect([directory]);
  const { db } = connection;
  try {
    const queries = goldQueries(generation.primary_weather_source_id, generation.primary_weather_station_id);
    // Each downstream SELECT reads the Parquet actually written by the previous step.
    for (const name of [...Object.keys(rows), ...Object.keys(queries)]) {
      const table = TABLES[name];
      await createTable(db, table);
      if (table.layer === "silver") {
        await upsert(db, table, rows[name]);
      }
      else await db.run(`INSERT INTO ${name} ${queries[name]}`);
      const file = join(directory, name + ".parquet");
      // Athena engine 3 reads millisecond timestamps; Bronze and ledger values keep their original precision.
      const stamps = table.columns.filter(c => c.logicalType === "timestamp_jst")
        .map(c => `date_trunc('milliseconds', ${c.name}) AS ${c.name}`);
      const projection = stamps.length ? `* REPLACE (${stamps.join(", ")})` : "*";
      const ordered = `SELECT ${projection} FROM ${name} ORDER BY ${table.primaryKey.join(", ")}`;
      await db.run(`COPY (${ordered}) TO ${sqlString(file)} (FORMAT PARQUET, COMPRESSION SNAPPY)`);
      await db.run(`DROP TABLE ${name}`);
      await db.run(`CREATE VIEW ${name} AS SELECT * FROM read_parquet(${sqlString(file)})`);
      const [row] = await select(db, `SELECT count(*) AS n FROM ${name}`);
      manifest.tables[name] = tableEntry(table, [file], directory, Number(row.n));
    }
    writeJson(join(directory, LOCAL_MANIFEST), manifest);
    return manifest;
  } finally {
    connection.close();
  }
}

function checksums(root: string) {
  return readdirSync(root, { recursive: true, withFileTypes: true })
    .filter(entry => entry.isFile()).map(entry => {
      const file = join(entry.parentPath, entry.name);
      return [file.slice(root.length + 1), sha256(file)];
    }).sort();
}

function realBronze(root: string, input: RealInput, version: string) {
  for (const original of input.originals) {
    // The loader checked the bytes it normalized. Recheck at the copy boundary so
    // an updating ledger cannot silently change the archived inputs mid-build.
    if (sha256(original.path) !== original.sha256) throw new Error(`Input changed while building: ${original.key}`);
    if (!/^bronze\/originals\/[a-f0-9]{64}(\.[a-z0-9]+)?$/.test(original.key)) {
      throw new Error(`Invalid original key: ${original.key}`);
    }
    copy(root, original.key, original.path);
    if (sha256(join(root, original.key)) !== original.sha256) throw new Error(`Input changed while copying: ${original.key}`);
  }
  const ledger = join(root, "bronze", "batches", version);
  mkdirSync(ledger, { recursive: true });
  writeJson(join(ledger, "receipts.json"), input.receipts);
  writeJson(join(ledger, "input.json"), input.report);
}

function coverage(tables: Record<string, Row[]>, input: RealInput) {
  return Object.fromEntries(Object.entries(tables).map(([name, rows]) => {
    const dates = [...new Set(rows.flatMap(row => {
      const date = row.observed_date_jst ?? row.service_date_jst ?? row.date_jst ?? row.session_date_jst ?? row.event_date_jst;
      return typeof date === "string" ? [date] : [];
    }))].sort();
    return [name, { rowCount: rows.length, requestedJst: input.report.range,
      representedJst: dates.length ? { from: dates[0], to: dates.at(-1), dates } : null,
      inputGaps: input.report.gaps }];
  }));
}

async function buildPreparedAnalytics(output: string, version: string, publishedAtJst: string,
  bucket: string, input: BuildInput, writeBronze: (directory: string) => void, real?: RealInput) {
  const plan = analyticsPlan(bucket, version, input.generation);
  const target = resolve(output);
  mkdirSync(dirname(target), { recursive: true });
  const temp = mkdtempSync(join(dirname(target), ".analytics-"));
  const stage = join(temp, "bundle");
  const parquet = join(temp, "parquet");
  mkdirSync(parquet);
  try {
    const manifest = await materialize(parquet, input);
    const delivery = join(stage, "objects");
    await exportDeliverySnapshot(parquet, delivery, { version, publishedAtJst });
    writeBronze(delivery);
    writeJson(join(stage, "plan.json"), plan);
    const reader = new DuckDBParquetAdapter(parquet);
    const tables: Record<string, Row[]> = {};
    try {
      for (const [name, table] of Object.entries(TABLES)) {
        tables[name] = await reader.readTable(name);
        // Local results must never occupy the empty destination required by Athena CTAS.
        const prefix = table.layer === "silver" ? "silver" : "gold-reference";
        const key = `${prefix}/${version}/${name}/part.parquet`;
        copy(delivery, key, join(parquet, name + ".parquet"));
        manifest.tables[name].files = { [key]: sha256(join(delivery, key)) };
      }
    } finally {
      await reader.close();
    }
    const report = join(delivery, "runs", version);
    const layers = exportLayers(report, manifest, tables);
    const dates = tables.dim_datetime_jst.map(r => String(r.date_jst)).sort();
    // Keep the actual registration plan and SQL beside the immutable run data,
    // including when the caller removes its local working directory.
    writeJson(join(report, "plan.json"), plan);
    mkdirSync(join(report, "sql"));
    for (const query of plan.gold) writeFileSync(join(report, "sql", query.name + ".sql"), query.sql + "\n");
    writeJson(join(report, "manifest.json"), { ...manifest, layers, version, publishedAtJst,
      reprocessedJst: { from: dates[0], to: dates.at(-1) },
      ...(real ? { inputFingerprint: real.report.inputFingerprint, input: real.report,
        tableCoverage: coverage(tables, real) } : {}) });
    try {
      renameSync(stage, target);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && ["EEXIST", "ENOTEMPTY"].includes(String(error.code)))) throw error;
      deepStrictEqual(checksums(target), checksums(stage), "Different or damaged analytics bundle");
    }
    return { version, layers, tables: Object.keys(tables).length };
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function buildAnalytics(output: string, version: string, publishedAtJst: string,
  bucket: string, source = DEFAULT_SOURCE) {
  const input = silverRows(source);
  return buildPreparedAnalytics(output, version, publishedAtJst, bucket,
    { ...input, dataClassification: DataClassification.SYNTHETIC_FIXTURE },
    directory => bronze(source, directory, input, version));
}

/** Build from an existing acquisition ledger; this path never fetches source data. */
export async function buildAnalyticsInput(output: string, version: string, publishedAtJst: string,
  bucket: string, input: RealInput) {
  return buildPreparedAnalytics(output, version, publishedAtJst, bucket, input,
    directory => realBronze(directory, input, version), input);
}

export async function buildRealAnalytics(output: string, version: string, publishedAtJst: string,
  bucket: string, inputConfig: string) {
  return buildAnalyticsInput(output, version, publishedAtJst, bucket, loadRealInput(inputConfig));
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const { values } = parseArgs({ options: {
    output: { type: "string" }, version: { type: "string" }, bucket: { type: "string" }, "published-at-jst": { type: "string" },
    input: { type: "string" },
  } });
  const { output, version, bucket, "published-at-jst": published } = values;
  if (!output || !version || !bucket || !published) throw new Error("Specify --output --version --bucket --published-at-jst");
  console.log(values.input
    ? await buildRealAnalytics(output, version, published, bucket, values.input)
    : await buildAnalytics(output, version, published, bucket));
}
