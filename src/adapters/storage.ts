import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { isAbsolute } from "node:path";
import {
  BIGINT, BOOLEAN, DOUBLE, LIST, VARCHAR, DuckDBDateValue, DuckDBInstance, DuckDBListValue,
  DuckDBTimestampTZValue, listValue,
} from "@duckdb/node-api";
import type { DuckDBConnection, DuckDBType, DuckDBValue } from "@duckdb/node-api";
import { TIMEZONE } from "../contracts/constants.js";

export const LOCAL_MANIFEST = "manifest.json";
export const FABRIC_MANIFEST = "_fabric_export_manifest.json";

export type Scalar = string | number | boolean | null;
export type Cell = Scalar | readonly string[];
export type Row = Record<string, Cell>;

export function sqlString(value: string): string {
  return "'" + value.replaceAll("'", "''") + "'";
}

export async function connect(directories: readonly string[] = []) {
  if (directories.some((path) => !isAbsolute(path))) {
    throw new Error("DuckDB file access requires absolute local directories");
  }
  const instance = await DuckDBInstance.create(":memory:", {
    threads: "1", autoload_known_extensions: "false", autoinstall_known_extensions: "false",
  });
  try {
    const db = await instance.connect();
    try {
      await db.run(`SET TimeZone = ${sqlString(TIMEZONE)}`);
      await db.run(`SET allowed_directories = [${directories.map(sqlString).join(", ")}]`);
      await db.run("SET enable_external_access = false");
      await db.run("SET lock_configuration = true");
      return {
        db,
        close() {
          db.closeSync();
          instance.closeSync();
        },
      };
    } catch (error) {
      db.closeSync();
      throw error;
    }
  } catch (error) {
    instance.closeSync();
    throw error;
  }
}

function jstTimestamp(value: DuckDBTimestampTZValue): string {
  if (!value.isFinite) throw new Error("Non-finite DuckDB timestamp");
  const localMicros = value.micros + 9n * 3600n * 1_000_000n;
  const fraction = ((localMicros % 1_000_000n) + 1_000_000n) % 1_000_000n;
  const instant = new Date(Number((localMicros - fraction) / 1000n)).toISOString();
  const micros = fraction ? "." + fraction.toString().padStart(6, "0") : "";
  return instant.slice(0, -5) + micros + "+09:00";
}

export function normalizeDuckDBValue(value: DuckDBValue): Cell {
  if (value === null || typeof value === "string" || typeof value === "boolean" || typeof value === "number") {
    return value;
  }
  if (typeof value === "bigint") {
    const integer = Number(value);
    if (!Number.isSafeInteger(integer)) throw new Error(`Unsafe DuckDB integer: ${value}`);
    return integer;
  }
  if (value instanceof DuckDBDateValue && value.isFinite) return value.toString();
  if (value instanceof DuckDBTimestampTZValue) return jstTimestamp(value);
  if (value instanceof DuckDBListValue) {
    return value.items.map((item) => {
      if (typeof item !== "string") throw new Error("Expected a string in DuckDB list");
      return item;
    });
  }
  throw new Error(`Unsupported DuckDB value: ${String(value)}`);
}

const STRING_LIST = LIST(VARCHAR);

// Neo cannot infer the child type of an empty list.
export function bindParameters(cells: readonly Cell[]): [DuckDBValue[], DuckDBType[]] {
  const values: DuckDBValue[] = [];
  const types: DuckDBType[] = [];
  for (const value of cells) {
    if (value !== null && typeof value === "object") {
      values.push(listValue(value));
      types.push(STRING_LIST);
    } else {
      values.push(value);
      if (typeof value === "number") types.push(Number.isSafeInteger(value) ? BIGINT : DOUBLE);
      else types.push(typeof value === "boolean" ? BOOLEAN : VARCHAR);
    }
  }
  return [values, types];
}

export async function select(db: DuckDBConnection, sql: string, params: Cell[] = []): Promise<Row[]> {
  const result = await db.runAndReadAll(sql, ...bindParameters(params));
  return result.getRowObjects().map((row) => Object.fromEntries(
    Object.entries(row).map(([name, value]) => [name, normalizeDuckDBValue(value)]),
  ));
}

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, content: unknown): void {
  writeFileSync(path, JSON.stringify(content, null, 2) + "\n", "utf8");
}

export function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

export async function copyParquet(db: DuckDBConnection, query: string, path: string): Promise<void> {
  await db.run(`COPY (${query}) TO ${sqlString(path)} (FORMAT PARQUET, COMPRESSION ZSTD)`);
}
