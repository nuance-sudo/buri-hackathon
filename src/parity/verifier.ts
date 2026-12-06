import { CORE_HOURS, CRS, GOVERNANCE_NOTES, RIPPLE_NOTE, SCHEMA_VERSION, TIMEZONE, hourStart } from "../contracts/constants.js";
import { DataClassification } from "../contracts/enums.js";
import { camelCaseRow } from "../contracts/models.js";
import { TABLES, TYPE_MAPPINGS, columnMetadata, sparkSchema } from "../contracts/schemas.js";
import type { Column, TableContract } from "../contracts/schemas.js";
import { provenanceKey } from "../adapters/duckdb-local.js";
import type { InspectableSnapshot, ParquetNode, PartDescription, SnapshotMetadata } from "../adapters/ports.js";
import type { Row } from "../adapters/storage.js";

export const SCHEMA = "schema";
export const GOVERNANCE = "governance";
export const QUERIES = "query_results";
export const VALUES = "null_zero_and_finite";
const CATEGORIES = [SCHEMA, GOVERNANCE, QUERIES, VALUES] as const;
export type Category = typeof CATEGORIES[number];

export interface ParityDiff {
  category: Category;
  path: string;
  message: string;
  local: unknown;
  fabric: unknown;
}
export interface ParityReport {
  passed: boolean;
  checks: Record<Category, boolean>;
  diffs: ParityDiff[];
}

function jsonValue(value: unknown): unknown {
  if (typeof value === "number" && !Number.isFinite(value)) return String(value);
  if (Array.isArray(value)) return value.map(jsonValue);
  if (isRecord(value)) {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, jsonValue(child)]));
  }
  return value ?? null;
}

function recordDiff(diffs: ParityDiff[], category: Category, path: string, message: string,
                    local?: unknown, fabric?: unknown) {
  diffs.push({ category, path, message, local: jsonValue(local), fabric: jsonValue(fabric) });
}

export function parityReport(diffs: ParityDiff[]): ParityReport {
  return {
    passed: diffs.length === 0,
    checks: {
      [SCHEMA]: !diffs.some((diff) => diff.category === SCHEMA),
      [GOVERNANCE]: !diffs.some((diff) => diff.category === GOVERNANCE),
      [QUERIES]: !diffs.some((diff) => diff.category === QUERIES),
      [VALUES]: !diffs.some((diff) => diff.category === VALUES),
    },
    diffs,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function union<T>(left: Iterable<T>, right: Iterable<T>): Set<T> {
  return new Set([...left, ...right]);
}

interface FloatComparison {
  tolerance: number;
  fields: ReadonlySet<string>;
}

function compare(diffs: ParityDiff[], category: Category, path: string, local: unknown, fabric: unknown,
                 floats?: FloatComparison, field = ""): void {
  if (isRecord(local) && isRecord(fabric)) {
    for (const name of [...union(Object.keys(local), Object.keys(fabric))].sort()) {
      const child = `${path}.${name}`;
      if (!Object.hasOwn(local, name) || !Object.hasOwn(fabric, name)) {
        recordDiff(diffs, category, child, "Missing field", local[name], fabric[name]);
      } else {
        compare(diffs, category, child, local[name], fabric[name], floats, name);
      }
    }
    return;
  }
  if (Array.isArray(local) && Array.isArray(fabric) && local.length === fabric.length) {
    local.forEach((value, index) => compare(diffs, category, `${path}[${index}]`, value, fabric[index], floats, field));
    return;
  }
  if ([local, fabric].some((value) => typeof value === "number" && !Number.isFinite(value))) {
    recordDiff(diffs, VALUES, path, "Non-finite value", local, fabric);
    return;
  }
  if (floats?.fields.has(field) && typeof local === "number" && typeof fabric === "number" &&
      Math.abs(local - fabric) <= floats.tolerance) return;
  if ((local === null && fabric === 0) || (local === 0 && fabric === null)) {
    recordDiff(diffs, VALUES, path, "NULL differs from numeric zero", local, fabric);
  }
  if (local !== fabric) recordDiff(diffs, category, path, "Values differ", local, fabric);
}

function parquetColumns(nodes: ParquetNode[]): ParquetNode[][] {
  const rootChildren = nodes[0]?.num_children;
  if (rootChildren == null || !Number.isSafeInteger(rootChildren) || rootChildren < 0) {
    throw new Error("Invalid Parquet root");
  }
  const groups: ParquetNode[][] = [];
  let index = 1;
  for (let child = 0; child < rootChildren; child++) {
    const start = index;
    let pending = 1;
    while (pending > 0) {
      if (index >= nodes.length) throw new Error("Truncated Parquet schema");
      const children = nodes[index++].num_children ?? 0;
      if (!Number.isSafeInteger(children) || children < 0) throw new Error("Invalid Parquet child count");
      pending += children - 1;
    }
    groups.push(nodes.slice(start, index));
  }
  if (index !== nodes.length) throw new Error("Unexpected Parquet schema nodes");
  return groups;
}

function parquetString(field: ParquetNode): boolean {
  return field.type === "BYTE_ARRAY" &&
    (field.converted_type === "UTF8" || (field.logical_type ?? "").includes("StringType"));
}

function physicalCompatible(column: Column, nodes: ParquetNode[]): boolean {
  const field = nodes[0];
  if (field.name !== column.name || (field.repetition_type !== "OPTIONAL" && field.repetition_type !== "REQUIRED") ||
      (column.nullable && field.repetition_type !== "OPTIONAL")) return false;
  const logical = field.logical_type ?? "";
  if (column.logicalType === "string_list") {
    return (field.converted_type === "LIST" || logical.includes("ListType")) &&
      nodes.length === 3 && field.num_children === 1 &&
      nodes[1].repetition_type === "REPEATED" && nodes[1].num_children === 1 && parquetString(nodes[2]);
  }
  if (nodes.length !== 1) return false;
  switch (column.logicalType) {
    case "string":
    case "time_jst":
      return parquetString(field);
    case "date":
      return field.type === "INT32" && (field.converted_type === "DATE" || logical.includes("DateType"));
    case "timestamp_jst":
      return field.type === "INT64" && logical.includes("isAdjustedToUTC=1") && logical.includes("MICROS=MicroSeconds()");
    default:
      return field.type === TYPE_MAPPINGS[column.logicalType].parquet;
  }
}

function checkPart(diffs: ParityDiff[], table: TableContract, path: string, part: PartDescription): void {
  if ("error" in part) {
    recordDiff(diffs, SCHEMA, path, part.error);
    return;
  }
  const expected = table.columns.map((column) => [column.name, TYPE_MAPPINGS[column.logicalType].duckdb]);
  const actual = part.columns.map((column) => [column.column_name, column.column_type]);
  compare(diffs, SCHEMA, path + ".duckdb", expected, actual);
  try {
    const groups = parquetColumns(part.parquet_schema);
    compare(diffs, SCHEMA, path + ".parquet_field_count", table.columns.length, groups.length);
    for (const [index, column] of table.columns.entries()) {
      const nodes = groups[index];
      if (!nodes || !physicalCompatible(column, nodes)) {
        recordDiff(diffs, SCHEMA, `${path}.${column.name}`, "Incompatible Parquet physical schema",
          TYPE_MAPPINGS[column.logicalType].parquet, nodes);
      }
    }
  } catch (error) {
    recordDiff(diffs, SCHEMA, path + ".parquet_schema", String(error));
  }
}

function deltaFields(fields: unknown[]) {
  return fields.map((field) => {
    if (!isRecord(field)) throw new Error("Invalid Delta field");
    const { name, type, nullable } = field;
    return { name, type, nullable };
  });
}

function physicalDeclaration(columns: unknown): unknown {
  if (!Array.isArray(columns) || !columns.every(isRecord)) return columns;
  return columns.map(({ description: _description, ...metadata }) => metadata);
}

async function checkDescriptions(diffs: ParityDiff[], repository: InspectableSnapshot, label: Side) {
  const descriptions = await repository.describeTables();
  compare(diffs, SCHEMA, `${label}.tables`, Object.keys(TABLES).sort(), Object.keys(descriptions).sort());
  for (const table of Object.values(TABLES)) {
    const path = `${label}.${table.name}`;
    const description = descriptions[table.name];
    if (!description?.declared || !Object.keys(description.parts).length) {
      recordDiff(diffs, SCHEMA, path, "Missing table declaration or no Parquet parts");
      continue;
    }
    const { declared, parts } = description;
    compare(diffs, SCHEMA, path + ".layer", table.layer, declared.layer);
    compare(diffs, SCHEMA, path + ".primary_key", table.primaryKey, declared.primary_key);
    compare(diffs, SCHEMA, path + ".columns", physicalDeclaration(table.columns.map(columnMetadata)),
      physicalDeclaration(declared.columns));
    if (label === "fabric") {
      try {
        const delta = declared.delta;
        if (!delta || !Number.isSafeInteger(delta.version) || delta.version < 0 || typeof delta.schemaString !== "string") {
          throw new Error("Delta version and schemaString are required");
        }
        const spark: unknown = JSON.parse(delta.schemaString);
        if (!isRecord(spark) || spark.type !== "struct" || !Array.isArray(spark.fields)) {
          throw new Error("Delta schema must be a Spark struct");
        }
        compare(diffs, SCHEMA, path + ".delta.schema", deltaFields(sparkSchema(table.name).fields), deltaFields(spark.fields));
      } catch (error) {
        recordDiff(diffs, SCHEMA, path + ".delta", `Invalid Delta schema metadata: ${String(error)}`);
      }
    }
    compare(diffs, GOVERNANCE, path + ".files", declared.files, Object.fromEntries(
      Object.entries(parts).map(([file, part]) => [file, "sha256" in part ? part.sha256 : null]),
    ));
    compare(diffs, SCHEMA, path + ".row_count", declared.row_count,
      Object.values(parts).reduce((sum, part) => sum + ("row_count" in part ? part.row_count : 0), 0));
    for (const [file, part] of Object.entries(parts)) checkPart(diffs, table, `${label}/${file}`, part);
  }
}

type Side = "local" | "fabric";
const CLASSIFICATIONS: ReadonlySet<unknown> = new Set(Object.values(DataClassification));

function checkMetadata(diffs: ParityDiff[], repository: InspectableSnapshot, label: Side): SnapshotMetadata {
  const metadata = repository.snapshotMetadata;
  const expected = {
    format: label === "fabric" ? "fabric-lakehouse-parquet" : "duckdb-parquet",
    schema_version: SCHEMA_VERSION, timezone: TIMEZONE, crs: CRS, notes: GOVERNANCE_NOTES,
  };
  for (const key of Object.keys(expected) as (keyof typeof expected)[]) {
    compare(diffs, GOVERNANCE, `${label}.${key}`, expected[key], metadata[key]);
  }
  const classes = Array.isArray(metadata.data_classification) ? metadata.data_classification : [metadata.data_classification];
  if (!classes.length || classes.some((value) => !CLASSIFICATIONS.has(value))) {
    recordDiff(diffs, GOVERNANCE, `${label}.data_classification`, "Missing or invalid snapshot classification", undefined, classes);
  }
  return metadata;
}

const SHA256 = /^[0-9a-f]{64}$/;
const JST_TIMESTAMP = /^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,6})?\+09:00$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const LOCAL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

function rowInvariants(diffs: ParityDiff[], table: TableContract, row: Row, label: Side, key: string,
                       provenance: Map<string, Row>, metadata: SnapshotMetadata | undefined): void {
  const require = (condition: boolean, message: string, field: string, category: Category = VALUES) => {
    if (!condition) recordDiff(diffs, category, `${label}.${table.name}${key}.${field}`, message, undefined, row[field]);
  };

  for (const column of table.columns) {
    const name = column.name;
    const value = row[name];
    require(Object.hasOwn(row, name), "Missing field", name, SCHEMA);
    if (value == null) {
      require(column.nullable, "NULL in required column", name, SCHEMA);
      continue;
    }
    if (typeof value === "number") require(Number.isFinite(value), "Non-finite value", name);
    const expected = TYPE_MAPPINGS[column.logicalType].tsType;
    if (expected === "string[]") {
      require(Array.isArray(value) && value.every((item) => typeof item === "string"), "Non-string array element", name, SCHEMA);
    } else {
      require(typeof value === expected, `Expected ${expected}`, name, SCHEMA);
    }
    if (column.logicalType === "integer" || column.logicalType === "long") {
      require(Number.isSafeInteger(value), "Expected safe integer", name);
    }
    if (column.enum) {
      require(Object.values(column.enum).some((member) => member === value), "Invalid enumerated value", name,
        name === "data_classification" ? GOVERNANCE : VALUES);
    }
    if (column.constant !== undefined) require(value === column.constant, "Contract constant differs", name, GOVERNANCE);
    if (column.minimum !== undefined) require(typeof value === "number" && value >= column.minimum, "Value below minimum", name);
    if (column.maximum !== undefined) require(typeof value === "number" && value <= column.maximum, "Value above maximum", name);
    if (column.logicalType === "timestamp_jst") {
      require(typeof value === "string" && JST_TIMESTAMP.test(value) && Number.isFinite(Date.parse(value)),
        "Timestamp must use JST", name, GOVERNANCE);
    }
    if (column.logicalType === "date") require(typeof value === "string" && DATE.test(value), "Expected ISO date", name);
    if (column.logicalType === "time_jst") require(typeof value === "string" && LOCAL_TIME.test(value), "Expected JST clock time", name);
  }

  if (table.allowedClassifications.length) {
    require(table.allowedClassifications.some((value) => value === row.data_classification),
      "Classification is invalid for this table", "data_classification", GOVERNANCE);
  }
  if (metadata?.data_classification === DataClassification.SYNTHETIC_FIXTURE && Object.hasOwn(row, "data_classification")) {
    require(row.data_classification === DataClassification.SYNTHETIC_FIXTURE,
      "Synthetic snapshot contains a non-synthetic row", "data_classification", GOVERNANCE);
  }
  if (table.name === "dim_dataset_provenance") {
    for (const field of ["source_name", "source_url", "source_id", "dataset_version", "attribution_text", "license_note"]) {
      require(typeof row[field] === "string" && row[field].trim().length > 0, "Missing provenance field", field, GOVERNANCE);
    }
    require(typeof row.content_sha256 === "string" && SHA256.test(row.content_sha256),
      "Missing or invalid SHA-256", "content_sha256", GOVERNANCE);
  } else if (Object.hasOwn(row, "source_id") && Object.hasOwn(row, "dataset_version")) {
    const source = provenance.get(provenanceKey(row.source_id, row.dataset_version));
    require(source !== undefined, "Provenance reference is missing", "source_id", GOVERNANCE);
    if (source) {
      require(row.data_classification === source.data_classification,
        "Classification differs from source", "data_classification", GOVERNANCE);
      const field = Object.hasOwn(row, "fetched_at_jst") ? "fetched_at_jst" : "source_fetched_at_jst";
      require(row[field] === source.fetched_at_jst, "Acquisition timestamp differs from source", field, GOVERNANCE);
    }
  }

  const day = row.observed_date_jst ?? row.service_date_jst ?? row.date_jst;
  if (typeof day === "string" && typeof row.hour_jst === "number" && Object.hasOwn(row, "observed_at_jst")) {
    require(row.observed_at_jst === hourStart(day, row.hour_jst),
      "Timestamp does not align to its JST date and hour", "observed_at_jst", GOVERNANCE);
  }
  if (Object.hasOwn(row, "is_core_observation_hour")) {
    const core = typeof row.hour_jst === "number" && CORE_HOURS.includes(row.hour_jst);
    require(row.is_core_observation_hour === core, "Core hours must be 05 through 23", "is_core_observation_hour");
  }
  if (table.name === "fact_transit_stop_hourly") {
    const covered = row.validity_status === "valid";
    for (const field of ["scheduled_departures", "feed_uid", "feed_version", "feed_start_date", "feed_end_date",
      "route_ids", "active_service_ids"]) {
      require((row[field] != null) === covered, "Transit coverage and presence disagree", field);
    }
  }
  if (table.name === "gold_ripple_event_comparison") {
    if (row.baseline_count === null || row.baseline_count === 0) {
      require(row.delta_rate === null, "Delta rate is undefined at a zero or missing baseline", "delta_rate");
    }
    require(row.causal_disclaimer === RIPPLE_NOTE, "Missing causal disclaimer", "causal_disclaimer", GOVERNANCE);
  }
}

type Repositories = Record<Side, InspectableSnapshot>;
type Metadata = Partial<Record<Side, SnapshotMetadata>>;
const PROVENANCE = "dim_dataset_provenance";

async function checkTables(diffs: ParityDiff[], repositories: Repositories, metadata: Metadata, tolerance: number) {
  const provenance = { local: new Map<string, Row>(), fabric: new Map<string, Row>() };
  for (const name of [PROVENANCE, ...Object.keys(TABLES).filter((name) => name !== PROVENANCE)]) {
    const table = TABLES[name];
    const bySide: Partial<Record<Side, Map<string, Row>>> = {};
    for (const label of ["local", "fabric"] as const) {
      try {
        const index = new Map<string, Row>();
        for (const row of await repositories[label].readTable(name)) {
          const key = JSON.stringify(table.primaryKey.map((field) => row[field]));
          rowInvariants(diffs, table, row, label, key, provenance[label], metadata[label]);
          if (index.has(key)) recordDiff(diffs, SCHEMA, `${label}.${name}${key}`, "Duplicate natural primary key");
          index.set(key, row);
        }
        bySide[label] = index;
        if (name === PROVENANCE) provenance[label] = index;
      } catch (error) {
        recordDiff(diffs, SCHEMA, `${label}.${name}`, `Cannot read or validate table: ${String(error)}`);
      }
    }
    const { local, fabric } = bySide;
    if (!local || !fabric) continue;
    const category = name === PROVENANCE ? GOVERNANCE : QUERIES;
    const floats = { tolerance, fields: new Set(table.columns.filter((col) => col.logicalType === "double").map((col) => col.name)) };
    for (const key of [...union(local.keys(), fabric.keys())].sort()) {
      const path = `table.${name}${key}`;
      if (!local.has(key) || !fabric.has(key)) {
        recordDiff(diffs, category, path, "Missing natural key", local.get(key), fabric.get(key));
      } else {
        compare(diffs, category, path, local.get(key), fabric.get(key), floats);
      }
    }
  }
}

interface ParityOptions {
  targetDates: readonly string[];
  eventIds: readonly string[];
  floatTol?: number;
}

type Query = [string, (repository: InspectableSnapshot) => Promise<unknown>];

async function query(diffs: ParityDiff[], label: Side, repository: InspectableSnapshot, [name, execute]: Query) {
  try {
    return await execute(repository);
  } catch (error) {
    recordDiff(diffs, QUERIES, `${label}.${name}`, `Cannot execute query: ${String(error)}`);
    return undefined;
  }
}

const QUERY_FLOAT_FIELDS = new Set(Object.keys(camelCaseRow(Object.fromEntries(
  Object.values(TABLES).flatMap((table) => table.columns)
    .filter((column) => column.logicalType === "double").map((column) => [column.name, true]),
))));

export async function verifyParity(localRepo: InspectableSnapshot, fabricRepo: InspectableSnapshot,
                                   { targetDates, eventIds, floatTol = 1e-6 }: ParityOptions): Promise<ParityReport> {
  if (!Number.isFinite(floatTol) || floatTol < 0) throw new Error("floatTol must be a finite nonnegative number");
  const diffs: ParityDiff[] = [];
  const repositories = { local: localRepo, fabric: fabricRepo };
  const metadata: Metadata = {};
  for (const label of ["local", "fabric"] as const) {
    try {
      metadata[label] = checkMetadata(diffs, repositories[label], label);
      await checkDescriptions(diffs, repositories[label], label);
    } catch (error) {
      recordDiff(diffs, SCHEMA, label, `Cannot inspect snapshot: ${String(error)}`);
    }
  }
  for (const key of ["data_classification", "timezone", "crs", "notes"] as const) {
    compare(diffs, GOVERNANCE, `snapshot.${key}`, metadata.local?.[key], metadata.fabric?.[key]);
  }
  for (const key of ["primary_weather_source_id", "primary_weather_station_id", "calendar_source_id",
    "transit_catalog_source_id", "transit_feeds", "transit_target_dates"] as const) {
    compare(diffs, GOVERNANCE, `snapshot.generation.${key}`, metadata.local?.generation?.[key], metadata.fabric?.generation?.[key]);
  }
  await checkTables(diffs, repositories, metadata, floatTol);
  const queries: Query[] = [
    ["getProvenance", (repo) => repo.getProvenance()],
    ["listLocations", (repo) => repo.listLocations()],
    ["getPedestrianCounts", (repo) => repo.getPedestrianCounts()],
    ["getPedestrianHourlyProfile", (repo) => repo.getPedestrianHourlyProfile()],
    ["getPedestrianHourlyProfile(all hours)", (repo) => repo.getPedestrianHourlyProfile({ coreHoursOnly: false })],
    ["getWeatherHourly", (repo) => repo.getWeatherHourly()],
    ["getWeatherHourly(includeAuxiliary)", (repo) => repo.getWeatherHourly({ includeAuxiliary: true })],
    ["listEvents", (repo) => repo.listEvents()],
    ["getLocationTramAccess", (repo) => repo.getLocationTramAccess()],
    ...targetDates.map((day): Query => [`getTransitStopHourly(${day})`, (repo) => repo.getTransitStopHourly(day)]),
    ...eventIds.flatMap((eventId) => [false, true].map((requireWeatherMatch): Query => [
      `getRippleComparison(${eventId}, ${requireWeatherMatch})`,
      (repo) => repo.getRippleComparison(eventId, { requireWeatherMatch }),
    ])),
  ];
  for (const spec of queries) {
    const local = await query(diffs, "local", localRepo, spec);
    const fabric = await query(diffs, "fabric", fabricRepo, spec);
    const name = spec[0];
    if (local !== undefined && fabric !== undefined) {
      compare(diffs, name === "getProvenance" ? GOVERNANCE : QUERIES, name,
        local, fabric, { fields: QUERY_FLOAT_FIELDS, tolerance: floatTol });
    }
  }
  return parityReport(diffs);
}
