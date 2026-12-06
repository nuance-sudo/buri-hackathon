import { createHash } from "node:crypto";
import { CRS, SCHEMA_VERSION, TIMEZONE } from "../contracts/constants.js";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { DataClassification } from "../contracts/enums.js";
import { TABLES, columnMetadata } from "../contracts/schemas.js";
import type { GenerationMetadata, SnapshotMetadata, TableDescriptions } from "./ports.js";
import { SHA256, checkRow } from "./row-contract.js";
import { SnapshotIntegrityError } from "./snapshot-errors.js";
import type { Row, Scalar } from "./storage.js";
import { TableAnalyticsRepository, provenanceKey } from "./table-repository.js";
import type { Filter } from "./table-repository.js";

export const DELIVERY_FORMAT = "toyama-pulse-delivery-json";
export const POINTER_KEY = "snapshots/current.json";
const VERSION = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/;
const PROVENANCE = "dim_dataset_provenance";
export const DELIVERY_TABLES = [PROVENANCE, ...Object.keys(TABLES).filter((name) => name !== PROVENANCE)];

export interface SnapshotPointer {
  version: string;
  manifestKey: string;
  publishedAtJst: string;
}

interface TableEntry {
  key: string;
  rowCount: number;
  sha256: string;
}

export interface DeliveryManifest {
  format: typeof DELIVERY_FORMAT;
  schemaVersion: typeof SCHEMA_VERSION;
  snapshotVersion: string;
  timezone: typeof TIMEZONE;
  crs: typeof CRS;
  dataClassification: SnapshotMetadata["data_classification"];
  notes: string[];
  generation: GenerationMetadata;
  tables: Record<string, TableEntry>;
}

export interface S3ObjectStore {
  getObject(key: string): Promise<Uint8Array>;
}

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SnapshotIntegrityError(message);
}

function record(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

export function digest(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

export function manifestKey(version: string): string {
  requireValid(typeof version === "string" && VERSION.test(version) && version !== "current.json",
    "Invalid delivery snapshot version");
  return `snapshots/${version}/delivery-manifest.json`;
}

export function tableKey(version: string, name: string): string {
  return `snapshots/${version}/tables/${name}.json`;
}

function json(bytes: Uint8Array, key: string): unknown {
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch (cause) {
    throw new SnapshotIntegrityError(`Invalid JSON in ${key}`, { cause });
  }
}

export function parsePointer(bytes: Uint8Array, key: string): SnapshotPointer {
  const value = json(bytes, key);
  requireValid(record(value) && typeof value.version === "string" &&
    value.manifestKey === manifestKey(value.version) && isJstTimestamp(value.publishedAtJst),
  "Invalid delivery snapshot pointer");
  return { version: value.version, manifestKey: value.manifestKey, publishedAtJst: value.publishedAtJst };
}

function validateGeneration(value: unknown): asserts value is GenerationMetadata {
  requireValid(record(value) && [
    "source_format", "primary_weather_source_id", "primary_weather_station_id", "transit_catalog_source_id",
    "calendar_source_id",
  ].every((key) => typeof value[key] === "string" && value[key].length > 0),
  "Invalid delivery generation metadata");
  requireValid(Array.isArray(value.transit_target_dates) && value.transit_target_dates.every(isIsoDate) &&
    Array.isArray(value.transit_feeds) && value.transit_feeds.every((feed: unknown) =>
      record(feed) && typeof feed.uid === "string" && isIsoDate(feed.start) && isIsoDate(feed.end) &&
      feed.start <= feed.end && Array.isArray(feed.agency_names) &&
      feed.agency_names.every((name) => typeof name === "string") &&
      Array.isArray(feed.route_types) && feed.route_types.every(Number.isSafeInteger)),
  "Invalid delivery transit metadata");
}

function parseManifest(bytes: Uint8Array, key: string, version: string): DeliveryManifest {
  const value = json(bytes, key);
  requireValid(record(value) && value.format === DELIVERY_FORMAT && value.schemaVersion === SCHEMA_VERSION &&
    value.snapshotVersion === version && value.timezone === TIMEZONE && value.crs === CRS,
  "Delivery manifest differs from the snapshot contract");
  const classification = value.dataClassification;
  const classes = Array.isArray(classification) ? classification : [classification];
  requireValid(classes.length && new Set(classes).size === classes.length &&
    classes.every((item) => Object.values(DataClassification).includes(item)) &&
    Array.isArray(value.notes) && value.notes.every((note) => typeof note === "string"),
  "Invalid delivery governance metadata");
  validateGeneration(value.generation);
  const tables = value.tables;
  requireValid(record(tables) && Object.keys(tables).length === DELIVERY_TABLES.length,
    "Delivery manifest has a different table set");
  for (const name of DELIVERY_TABLES) {
    const entry = tables[name];
    requireValid(record(entry) && entry.key === tableKey(version, name) && typeof entry.rowCount === "number" &&
      Number.isSafeInteger(entry.rowCount) && entry.rowCount >= 0 &&
      typeof entry.sha256 === "string" && SHA256.test(entry.sha256), `Invalid delivery manifest entry for ${name}`);
  }
  return value as unknown as DeliveryManifest;
}

function compare(left: Scalar, right: Scalar): number {
  if (left === right) return 0;
  if (left === null) return 1;
  if (right === null) return -1;
  // DuckDB's default ordering compares UTF-8 bytes and places NULL last.
  if (typeof left === "string" && typeof right === "string") {
    return Buffer.compare(Buffer.from(left), Buffer.from(right));
  }
  return left < right ? -1 : 1;
}

function compareRows(left: Row, right: Row, order: readonly string[]): number {
  for (const column of order) {
    const result = compare(left[column] as Scalar, right[column] as Scalar);
    if (result) return result;
  }
  return 0;
}

function matches(row: Row, [column, operator, expected]: Filter): boolean {
  if (expected == null) return true;
  const actual = row[column] as Scalar;
  if (actual === null) return false;
  if (operator === "=") return actual === expected;
  const result = compare(actual, expected);
  return operator === ">=" ? result >= 0 : result <= 0;
}

export class DeliverySnapshotAdapter extends TableAnalyticsRepository {
  private constructor(private readonly manifest: DeliveryManifest, private readonly rows: ReadonlyMap<string, Row[]>) {
    super({
      format: manifest.format, schema_version: manifest.schemaVersion, timezone: manifest.timezone, crs: manifest.crs,
      data_classification: manifest.dataClassification, notes: manifest.notes, generation: manifest.generation,
    });
  }

  static async load(store: S3ObjectStore, version: string): Promise<DeliverySnapshotAdapter> {
    const key = manifestKey(version);
    const manifest = parseManifest(await store.getObject(key), key, version);
    const tables = new Map(await Promise.all(DELIVERY_TABLES.map(async (name) => {
      const entry = manifest.tables[name];
      const bytes = await store.getObject(entry.key);
      requireValid(digest(bytes) === entry.sha256, `SHA-256 mismatch for ${name}`);
      const rows = json(bytes, entry.key);
      requireValid(Array.isArray(rows) && rows.length === entry.rowCount, `Invalid row count for ${name}`);
      return [name, rows] as const;
    })));
    const provenance = new Map<string, Row>();
    for (const name of DELIVERY_TABLES) {
      const table = TABLES[name];
      const rows = tables.get(name)!;
      const keys = new Set<string>();
      for (const row of rows) {
        requireValid(record(row) && Object.keys(row).length === table.columns.length, `Invalid columns for ${name}`);
        checkRow(table, row as Row, provenance, manifest.dataClassification, (_category, field, message) => {
          throw new SnapshotIntegrityError(`${name}.${field}: ${message}`);
        });
        const key = JSON.stringify(table.primaryKey.map((field) => row[field]));
        requireValid(!keys.has(key), `Duplicate natural key in ${name}`);
        keys.add(key);
        if (name === PROVENANCE) provenance.set(provenanceKey(row.source_id, row.dataset_version), row as Row);
      }
      rows.sort((a, b) => compareRows(a, b, table.primaryKey));
    }
    requireValid([...provenance.values()].some((row) => row.source_id === manifest.generation.transit_catalog_source_id),
      "Missing transit catalog provenance");
    return new DeliverySnapshotAdapter(manifest, tables);
  }

  async describeTables(): Promise<TableDescriptions> {
    return Object.fromEntries(DELIVERY_TABLES.map((name) => {
      const table = TABLES[name];
      const entry = this.manifest.tables[name];
      return [name, { declared: {
        layer: table.layer, primary_key: [...table.primaryKey], columns: table.columns.map(columnMetadata),
        row_count: entry.rowCount, files: { [entry.key]: entry.sha256 },
      }, parts: {} }];
    }));
  }

  protected override async selectRows(name: string, filters: Filter[] = [], orderBy?: readonly string[]): Promise<Row[]> {
    const table = this.rows.get(name);
    if (!table) throw new Error(`Unknown analytical table: ${name}`);
    const rows = table.filter((row) => filters.every((filter) => matches(row, filter)));
    if (orderBy) rows.sort((a, b) => compareRows(a, b, orderBy));
    return structuredClone(rows);
  }
}
