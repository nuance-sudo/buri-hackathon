import { CORE_HOURS, RIPPLE_NOTE, hourStart } from "../contracts/constants.js";
import { isIsoDate, isJstTimestamp } from "../contracts/dates.js";
import { DataClassification } from "../contracts/enums.js";
import { TYPE_MAPPINGS } from "../contracts/schemas.js";
import type { TableContract } from "../contracts/schemas.js";
import type { SnapshotMetadata } from "./ports.js";
import type { Row } from "./storage.js";
import { provenanceKey } from "./table-repository.js";

export const SCHEMA = "schema";
export const GOVERNANCE = "governance";
export const VALUES = "null_zero_and_finite";
type RowIssueCategory = typeof SCHEMA | typeof GOVERNANCE | typeof VALUES;

export const SHA256 = /^[0-9a-f]{64}$/;
const LOCAL_TIME = /^(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d$/;

export function checkRow(table: TableContract, row: Row, provenance: ReadonlyMap<string, Row>,
                         classification: SnapshotMetadata["data_classification"] | undefined,
                         report: (category: RowIssueCategory, field: string, message: string) => void): void {
  const require = (condition: boolean, message: string, field: string, category: RowIssueCategory = VALUES) => {
    if (!condition) report(category, field, message);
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
    if (column.pattern !== undefined) {
      require(typeof value === "string" && new RegExp(column.pattern).test(value), "Pattern mismatch", name);
    }
    if (column.constant !== undefined) require(value === column.constant, "Contract constant differs", name, GOVERNANCE);
    if (column.minimum !== undefined) require(typeof value === "number" && value >= column.minimum, "Value below minimum", name);
    if (column.maximum !== undefined) require(typeof value === "number" && value <= column.maximum, "Value above maximum", name);
    if (column.logicalType === "timestamp_jst") {
      require(isJstTimestamp(value),
        "Timestamp must use JST", name, GOVERNANCE);
    }
    if (column.logicalType === "date") require(isIsoDate(value), "Expected ISO date", name);
    if (column.logicalType === "time_jst") require(typeof value === "string" && LOCAL_TIME.test(value), "Expected JST clock time", name);
  }

  if (table.allowedClassifications.length) {
    require(table.allowedClassifications.some((value) => value === row.data_classification),
      "Classification is invalid for this table", "data_classification", GOVERNANCE);
  }
  if (classification === DataClassification.SYNTHETIC_FIXTURE && Object.hasOwn(row, "data_classification")) {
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
