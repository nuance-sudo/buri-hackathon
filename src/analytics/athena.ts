import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { isIsoDate } from "../contracts/dates.js";
import type { LogicalType, TableContract } from "../contracts/schemas.js";
import type { Row } from "../adapters/storage.js";

export interface AthenaPage {
  columns: { name: string; type: string }[];
  rows: (string | null)[][];
  nextToken?: string;
}

export interface QueryStatus {
  state: "QUEUED" | "RUNNING" | "SUCCEEDED" | "FAILED" | "CANCELLED";
  reason?: string;
  scannedBytes?: number;
}

/** The port keeps cloud credentials and SDK defaults out of the comparison code. */
export interface AthenaAccess {
  start(input: { sql: string; database: string; workgroup: string; output: string; token: string }): Promise<string>;
  status(queryId: string): Promise<QueryStatus>;
  results(queryId: string, nextToken?: string): Promise<AthenaPage>;
  stop(queryId: string): Promise<void>;
}

export interface QueryRecord {
  label: string;
  sql: string;
  queryId?: string;
  clientRequestToken: string;
  startedAt: string;
  finishedAt?: string;
  state: QueryStatus["state"] | "STARTING" | "ERROR" | "TIMED_OUT";
  scannedBytes?: number;
  estimatedUsd?: number;
  error?: string;
}

export function estimatedQueryUsd(scannedBytes: number, usdPerTb: number): number {
  if (!Number.isSafeInteger(scannedBytes) || scannedBytes < 0 || !Number.isFinite(usdPerTb) || usdPerTb < 0) {
    throw new Error("Invalid Athena cost inputs");
  }
  // Athena rounds to MB, with a 10 MB minimum. This excludes S3, Glue, tax, and transfer.
  return Math.max(10_000_000, Math.ceil(scannedBytes / 1_000_000) * 1_000_000) / 1_000_000_000_000 * usdPerTb;
}

export async function executeQuery(athena: AthenaAccess, input: {
  label: string; sql: string; database: string; workgroup: string; output: string; attemptId: string;
  maxScannedBytes: number; usdPerTb: number; timeoutMs?: number; pollMs?: number;
  signal?: AbortSignal; onChange?: (record: QueryRecord) => void;
}): Promise<QueryRecord & { queryId: string }> {
  const timeout = input.timeoutMs ?? 120_000;
  const poll = input.pollMs ?? 1_000;
  if (!Number.isFinite(timeout) || !(timeout > 0) || !Number.isFinite(poll) || !(poll >= 0) ||
      !Number.isSafeInteger(input.maxScannedBytes) || input.maxScannedBytes <= 0) {
    throw new Error("Invalid Athena execution limits");
  }
  const token = createHash("sha256").update(JSON.stringify([
    input.attemptId, input.database, input.workgroup, input.output, input.label, input.sql,
  ])).digest("hex");
  const record: QueryRecord = { label: input.label, sql: input.sql, clientRequestToken: token,
    startedAt: new Date().toISOString(), state: "STARTING" };
  const update = () => input.onChange?.({ ...record });
  let terminal = false;
  update();
  try {
    input.signal?.throwIfAborted();
    record.queryId = await athena.start({
      sql: input.sql, database: input.database, workgroup: input.workgroup, output: input.output, token,
    });
    if (!record.queryId) throw new Error("Athena did not return a query ID");
    const deadline = Date.now() + timeout;
    update();
    while (Date.now() < deadline) {
      input.signal?.throwIfAborted();
      const status = await athena.status(record.queryId);
      record.state = status.state;
      if (status.scannedBytes !== undefined) {
        if (!Number.isSafeInteger(status.scannedBytes) || status.scannedBytes < 0) {
          throw new Error("Invalid Athena scan statistics");
        }
        record.scannedBytes = status.scannedBytes;
        record.estimatedUsd = estimatedQueryUsd(status.scannedBytes, input.usdPerTb);
        if (status.scannedBytes > input.maxScannedBytes) throw new Error("Athena query exceeded the scan budget");
      }
      update();
      if (status.state === "SUCCEEDED") {
        terminal = true;
        if (record.scannedBytes === undefined) throw new Error("Athena scan statistics are missing");
        record.finishedAt = new Date().toISOString();
        update();
        return record as QueryRecord & { queryId: string };
      }
      if (status.state === "FAILED" || status.state === "CANCELLED") {
        terminal = true;
        throw new Error(`Athena ${status.state}: ${status.reason ?? record.queryId}`);
      }
      if (status.state !== "QUEUED" && status.state !== "RUNNING") throw new Error("Unknown Athena query state");
      await delay(Math.min(poll, Math.max(0, deadline - Date.now())), undefined, { signal: input.signal });
    }
    record.state = "TIMED_OUT";
    throw new Error(`Athena query timed out: ${record.queryId}`);
  } catch (error) {
    if (record.queryId && !terminal) {
      try { await athena.stop(record.queryId); }
      catch { record.error = "Query cancellation failed; stop this query ID before retrying. "; }
    }
    if (record.state !== "TIMED_OUT" && record.state !== "FAILED" && record.state !== "CANCELLED") record.state = "ERROR";
    record.error = (record.error ?? "") + (error instanceof Error ? error.message : "Athena execution failed");
    record.finishedAt = new Date().toISOString();
    update();
    throw error;
  }
}

function timestampMicros(value: string): bigint | null {
  const match = /^(\d{4}-\d{2}-\d{2})[T ]([01]\d|2[0-3]):([0-5]\d):([0-5]\d)(?:\.(\d{1,6}))?(Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)?$/.exec(value);
  if (!match || !isIsoDate(match[1])) return null;
  const millis = Date.parse(`${match[1]}T${match[2]}:${match[3]}:${match[4]}${match[6] ?? "Z"}`);
  if (!Number.isFinite(millis)) return null;
  return BigInt(millis) * 1_000n + BigInt((match[5] ?? "").padEnd(6, "0"));
}

export function matchesAthenaValue(value: string | null, expected: Row[string], kind: LogicalType,
  acceptEmulatorBooleans = false): boolean {
  if (value === null || expected === null) return value === expected;
  if (kind === "timestamp_jst") {
    const actual = timestampMicros(value);
    return typeof expected === "string" && actual !== null && actual === timestampMicros(expected);
  }
  if (kind === "date") return typeof expected === "string" && isIsoDate(value) && value === expected;
  if (kind === "integer" || kind === "long") {
    return typeof expected === "number" && Number.isSafeInteger(expected) && /^-?\d+$/.test(value) && BigInt(value) === BigInt(expected);
  }
  if (kind === "double") {
    return typeof expected === "number" && Number.isFinite(expected) &&
      /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value) &&
      Number.isFinite(Number(value)) && Math.abs(Number(value) - expected) <= 1e-8;
  }
  if (kind === "boolean") {
    return typeof expected === "boolean" && (value.toLowerCase() === String(expected) ||
      (acceptEmulatorBooleans && value === (expected ? "1" : "0")));
  }
  if (kind === "string_list") {
    try {
      const actual: unknown = JSON.parse(value);
      return Array.isArray(actual) && Array.isArray(expected) && actual.length === expected.length &&
        actual.every((item, index) => typeof item === "string" && item === expected[index]);
    } catch { return false; }
  }
  return typeof expected === "string" && value === expected;
}

const resultTypes: Record<LogicalType, RegExp> = {
  integer: /^(?:integer|int)$/, long: /^bigint$/, double: /^double$/, boolean: /^boolean$/,
  date: /^date$/, timestamp_jst: /^timestamp(?:\((?:3|6)\))?$/,
  string: /^varchar(?:\(\d+\))?$/, time_jst: /^varchar(?:\(\d+\))?$/, string_list: /^varchar(?:\(\d+\))?$/,
};

/** JSON-encode array columns so commas, quotes, empty lists, and NULL stay distinct. */
export function comparisonSql(table: TableContract): string {
  const columns = table.columns.map(column => column.logicalType === "string_list"
    ? `json_format(CAST("${column.name}" AS JSON)) AS "${column.name}"` : `"${column.name}"`);
  return `SELECT ${columns.join(", ")} FROM "${table.name}" ORDER BY ${table.primaryKey.map(key => `"${key}" ASC NULLS LAST`).join(", ")}`;
}

export async function compareQueryResults(athena: Pick<AthenaAccess, "results">, queryId: string,
  table: TableContract, reference: readonly Row[], options: {
    acceptEmulatorBooleans?: boolean;
    /** AWS Emulator 1.0.1246 reports Glue TIMESTAMP/DATE columns as VARCHAR. Values remain strictly checked. */
    acceptEmulatorTemporalVarchar?: boolean;
    signal?: AbortSignal;
  } = {}) {
  const keys = new Set(reference.map(row => JSON.stringify(table.primaryKey.map(key => row[key]))));
  if (keys.size !== reference.length) throw new Error(`Duplicate reference primary key: ${table.name}`);
  const seen = new Set<string>();
  let token: string | undefined;
  let count = 0;
  let pages = 0;
  do {
    options.signal?.throwIfAborted();
    const page = await athena.results(queryId, token);
    pages++;
    if (pages > reference.length + 2) throw new Error(`Excessive empty result pages: ${table.name}`);
    if (page.columns.length !== table.columns.length || page.columns.some((column, index) => {
      const expected = table.columns[index];
      if (column.name !== expected.name || typeof column.type !== "string") return true;
      const type = column.type.toLowerCase();
      const emulatorTemporal = options.acceptEmulatorTemporalVarchar &&
        ["timestamp_jst", "date"].includes(expected.logicalType) && type === "varchar";
      // The Emulator exposes some nullable boolean SQL expressions as INTEGER.
      // matchesAthenaValue still accepts only true/false or the exact strings 0/1.
      const emulatorBoolean = options.acceptEmulatorBooleans && expected.logicalType === "boolean" && type === "integer";
      return !resultTypes[expected.logicalType].test(type) && !emulatorTemporal && !emulatorBoolean;
    })) throw new Error(`Athena column names, order, or types differ: ${table.name}`);
    let rows = page.rows;
    if (pages === 1) {
      const [header, ...data] = rows;
      if (!header || header.length !== table.columns.length || header.some((field, index) => field !== table.columns[index].name)) {
        throw new Error(`Missing Athena result header: ${table.name}`);
      }
      rows = data;
    }
    for (const row of rows) {
      const expected = reference[count];
      if (!expected || row.length !== table.columns.length) throw new Error(`Athena row count or width differs: ${table.name}[${count}]`);
      for (const [index, column] of table.columns.entries()) {
        if (!matchesAthenaValue(row[index], expected[column.name], column.logicalType, options.acceptEmulatorBooleans)) {
          // Keep values (which can be real source data) out of operational logs.
          throw new Error(`Athena value differs: ${table.name}[${count}].${column.name}`);
        }
      }
      count++;
    }
    token = page.nextToken;
    if (token !== undefined) {
      if (!token || seen.has(token)) throw new Error(`Repeated or empty Athena result token: ${table.name}`);
      seen.add(token);
    }
  } while (token !== undefined);
  if (count !== reference.length) throw new Error(`Athena row count differs: ${table.name} (${count}/${reference.length})`);
  return { name: table.name, rows: count, pages, primaryKey: [...table.primaryKey], queryId };
}
