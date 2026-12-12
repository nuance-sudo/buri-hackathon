import { isDeepStrictEqual } from "node:util";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, renameSync, rmSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { DuckDBTimestampTZValue } from "@duckdb/node-api";
import type { DuckDBConnection } from "@duckdb/node-api";
import type { TableContract } from "../contracts/schemas.js";
import { createTable, tableEntry } from "../adapters/fixture-builder.js";
import { connect, copyParquet, readJson, sha256, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import { SCHEMA_VERSION, TIMEZONE } from "../contracts/constants.js";
import { isJstTimestamp } from "../contracts/dates.js";
import { PedestrianQualityFlag } from "../contracts/enums.js";
import { TABLES } from "../contracts/schemas.js";
import { ATTRIBUTION, SOURCE_PAGE, digest, expectedAt, history, normalize, selectVersion, sourceIdentity, timestampJst } from "./receipts.js";
import type { Range, Receipt, Target } from "./receipts.js";

// Bump this identifier whenever normalized data, version selection, or reports change.
const FORMAT = "passages-parquet-v2";
const HOURS = Array.from({ length: 24 }, (_, hour) => hour);
const MISSING = PedestrianQualityFlag.MISSING_SOURCE_FILE;

function counters() {
  return {
    slots: 0, count_available: 0, missing: 0, zero: 0, zero_ok: 0, all_zero_unannotated: 0,
    device_outage_notice: 0, missing_source_file: 0, without_selected_receipt: 0,
  };
}

function tally(counts: ReturnType<typeof counters>, row?: Row) {
  counts.slots++;
  if (!row || row.passing_count === null) counts.missing++;
  else counts.count_available++;
  if (row?.passing_count === 0) {
    counts.zero++;
    if (row.quality_flag === PedestrianQualityFlag.OK) counts.zero_ok++;
  }
  if (row?.quality_flag === PedestrianQualityFlag.ALL_ZERO_UNANNOTATED) counts.all_zero_unannotated++;
  if (row?.quality_flag === PedestrianQualityFlag.DEVICE_OUTAGE_NOTICE) counts.device_outage_notice++;
  if (row?.quality_flag === MISSING) counts.missing_source_file++;
  if (!row) counts.without_selected_receipt++;
}

function withMissingRate(counts: ReturnType<typeof counters>) {
  return { ...counts, missing_rate: counts.slots ? counts.missing / counts.slots : null };
}

function provenance(receipt: Receipt): Row {
  return {
    ...sourceIdentity(receipt), domain: "pedestrian", source_name: ATTRIBUTION, source_url: receipt.source_url,
    license_note: `富山市のデータを利用している旨を表示。 ${SOURCE_PAGE}`,
    attribution_text: ATTRIBUTION, content_sha256: receipt.content_sha256 ?? digest(JSON.stringify(receipt)),
    notes: receipt.content_sha256 === null ? "HTTP 404 取得記録の SHA-256。原本 CSV なし。" : "原本 CSV の SHA-256。",
  };
}

function timestampValue(value: string): DuckDBTimestampTZValue {
  // Use the offset to resolve whole seconds. Preserve the fractional part separately
  // because JavaScript Date stores only millisecond precision.
  const offset = value.slice(-6);
  const [seconds, fraction = ""] = value.slice(0, -6).split(".");
  return new DuckDBTimestampTZValue(BigInt(Date.parse(seconds + offset)) * 1000n + BigInt(fraction.padEnd(6, "0")));
}

// The selection already has one version per camera-day. Stream to fresh tables
// with primary keys so a duplicate is an error, even across batches.
async function appendRows(db: DuckDBConnection, table: TableContract, rows: Row[]) {
  const appender = await db.createAppender(table.name);
  try {
    for (const row of rows) {
      for (const { name, logicalType } of table.columns) {
        const value = row[name];
        if (value === null) appender.appendNull();
        else if (logicalType === "timestamp_jst") {
          if (!isJstTimestamp(value)) throw new Error(`Expected a JST timestamp in ${table.name}.${name}`);
          appender.appendTimestampTZ(timestampValue(value));
        }
        else if (typeof value === "string") appender.appendVarchar(value);
        else if (typeof value === "boolean") appender.appendBoolean(value);
        else if (typeof value === "number" && Number.isSafeInteger(value)) appender.appendBigInt(BigInt(value));
        else throw new Error(`Unexpected value in ${table.name}.${name}`);
      }
      appender.endRow();
    }
  } finally {
    appender.closeSync();
  }
}

export async function buildPassages(root: string, range: Range, targets: readonly Target[], asOf: string) {
  const cutoff = timestampJst(asOf);
  const selection = targets.map((target) => {
    const { selected, latest, firstAvailable, arrivalsAfter404, corrections } = selectVersion(history(root, target), cutoff);
    return {
      target, selected, latest, arrivalsAfter404, corrections,
      scheduled_update_at_jst: expectedAt(target.date),
      first_available_at_jst: firstAvailable?.fetched_at_jst ?? null,
      first_seen_minutes_since_scheduled_update: firstAvailable
        ? (Date.parse(firstAvailable.fetched_at_jst) - Date.parse(expectedAt(target.date))) / 60_000 : null,
    };
  });
  const inputs = {
    format: FORMAT, schema_version: SCHEMA_VERSION, timezone: TIMEZONE, date_from_jst: range.from, date_to_jst: range.to,
    as_of_jst: cutoff, source_page: SOURCE_PAGE, attribution: ATTRIBUTION, selection,
  };
  const id = digest(JSON.stringify(inputs));
  const output = resolve(root, "snapshots", id);
  const manifestFile = join(output, "manifest.json");
  const selectedDays = selection.filter(({ selected }) => selected).length;
  const manifestFor = (directory: string) => {
    const tables = [TABLES.fact_pedestrian_hourly, TABLES.dim_dataset_provenance];
    return {
      format: FORMAT, id, schema_version: SCHEMA_VERSION, timezone: TIMEZONE, as_of_jst: cutoff,
      date_from_jst: range.from, date_to_jst: range.to, source_page: SOURCE_PAGE, attribution: ATTRIBUTION,
      files: { "quality.json": sha256(join(directory, "quality.json")) },
      tables: Object.fromEntries(tables.map((table) => [
        table.name, tableEntry(table, [join(directory, table.name + ".parquet")], directory,
          table === TABLES.fact_pedestrian_hourly ? selectedDays * HOURS.length : selectedDays),
      ])),
    };
  };
  const validatePublished = () => {
    if (!isDeepStrictEqual(readJson(manifestFile), manifestFor(output))) {
      throw new Error(`Snapshot metadata or SHA-256 mismatch: ${manifestFile}`);
    }
  };
  if (existsSync(manifestFile)) {
    validatePublished();
    return manifestFile;
  }
  const staging = join(dirname(output), `.${id}-${randomUUID()}`);
  mkdirSync(staging, { recursive: true });

  try {
    const conn = await connect([staging]);
    try {
      for (const table of [TABLES.fact_pedestrian_hourly, TABLES.dim_dataset_provenance]) {
        await createTable(conn.db, table);
      }
      const byPeriod = { core_05_23: counters(), early_00_04: counters() };
      const byHour = HOURS.map(() => counters());
      const byLocation = new Map<string, ReturnType<typeof counters>>();
      const dateCoverage = new Map<string, { available: number; targets: number }>();
      let arrivals = 0;
      let corrections = 0;
      let csvFiles = 0;
      let maximumObservedDelay = Number.NEGATIVE_INFINITY;
      let pendingRows: Row[] = [];
      let pendingProvenance: Row[] = [];
      const flush = async () => {
        await appendRows(conn.db, TABLES.fact_pedestrian_hourly, pendingRows);
        await appendRows(conn.db, TABLES.dim_dataset_provenance, pendingProvenance);
        pendingRows = [];
        pendingProvenance = [];
      };
      await conn.db.run("BEGIN");
      for (const item of selection) {
        const { target, selected, arrivalsAfter404, first_seen_minutes_since_scheduled_update } = item;
        const location = target.camera.location_id;
        const byCamera = byLocation.get(location) ?? counters();
        byLocation.set(location, byCamera);
        const rows = selected ? normalize(root, target, selected) : [];
        if (selected) {
          pendingProvenance.push(provenance(selected));
          pendingRows.push(...rows);
        }
        const coverage = dateCoverage.get(target.date) ?? { available: 0, targets: 0 };
        coverage.targets++;
        if (selected?.status === "available") coverage.available++;
        dateCoverage.set(target.date, coverage);
        arrivals += arrivalsAfter404;
        corrections += item.corrections;
        if (first_seen_minutes_since_scheduled_update !== null) {
          csvFiles++;
          maximumObservedDelay = Math.max(maximumObservedDelay, first_seen_minutes_since_scheduled_update);
        }
        for (const hour of HOURS) {
          const row = rows[hour];
          tally(byPeriod[hour >= 5 ? "core_05_23" : "early_00_04"], row);
          tally(byHour[hour], row);
          tally(byCamera, row);
        }
        if (pendingRows.length >= 2400) await flush();
      }
      await flush();
      await conn.db.run("COMMIT");

      for (const table of [TABLES.fact_pedestrian_hourly, TABLES.dim_dataset_provenance]) {
        const path = join(staging, table.name + ".parquet");
        await copyParquet(conn.db, `SELECT * FROM ${table.name} ORDER BY ${table.primaryKey.join(", ")}`, path);
      }
      const report = {
        ...inputs,
        selected_csv_files: csvFiles,
        historical_arrivals_after_404: arrivals,
        historical_content_changes: corrections,
        max_first_seen_minutes_since_scheduled_update: csvFiles ? maximumObservedDelay : null,
        dates_without_csv: [...dateCoverage].filter(([, coverage]) => coverage.available === 0).map(([date]) => date),
        by_date: Object.fromEntries(dateCoverage),
        by_period: Object.fromEntries(Object.entries(byPeriod).map(([key, counts]) => [key, withMissingRate(counts)])),
        by_hour: byHour.map(withMissingRate),
        by_location: Object.fromEntries([...byLocation].map(([id, counts]) => [id, withMissingRate(counts)])),
      };
      const quality = join(staging, "quality.json");
      writeJson(quality, report);
      writeJson(join(staging, "manifest.json"), manifestFor(staging));
    } finally {
      conn.close();
    }
    try {
      renameSync(staging, output);
    } catch (error) {
      if (!existsSync(manifestFile)) throw error;
      validatePublished();
    }
    return manifestFile;
  } finally {
    rmSync(staging, { recursive: true, force: true });
  }
}
