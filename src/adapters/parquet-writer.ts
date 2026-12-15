import { relative } from "node:path";
import { isDeepStrictEqual } from "node:util";
import type { DuckDBConnection } from "@duckdb/node-api";
import { CORE_HOURS, hourStart } from "../contracts/constants.js";
import { TYPE_MAPPINGS, columnMetadata } from "../contracts/schemas.js";
import type { TableContract } from "../contracts/schemas.js";
import { weekday } from "./normalization.js";
import type { TableDeclaration } from "./ports.js";
import { bindParameters, sha256 } from "./storage.js";
import type { Cell, Row } from "./storage.js";

export function datetimeRows(days: string[], holidays: Set<string>): Row[] {
  return days.flatMap((day) => {
    const dow = weekday(day);
    const weekend = dow === 0 || dow === 6;
    const holiday = holidays.has(day);
    return Array.from({ length: 24 }, (_, hour) => ({
      observed_at_jst: hourStart(day, hour), date_jst: day, hour_jst: hour,
      day_of_week_iso: dow || 7, day_of_week_ja: "日月火水木金土"[dow],
      is_weekend: weekend, is_national_holiday: holiday,
      calendar_day_type: weekend || holiday ? "weekend_holiday" : "weekday",
      is_core_observation_hour: CORE_HOURS.includes(hour),
    }));
  });
}

export async function createTable(db: DuckDBConnection, table: TableContract): Promise<void> {
  const columns = table.columns.map((column) =>
    `${column.name} ${TYPE_MAPPINGS[column.logicalType].duckdb}${column.nullable ? "" : " NOT NULL"}`,
  );
  columns.push(`PRIMARY KEY (${table.primaryKey.join(", ")})`);
  await db.run(`CREATE TABLE ${table.name} (${columns.join(", ")})`);
}

export async function upsert(db: DuckDBConnection, table: TableContract, rows: Row[]): Promise<void> {
  const names = table.columns.map((column) => column.name);
  const unique = new Map<string, Cell[]>();
  for (const row of rows) {
    if (Object.keys(row).length !== names.length || names.some((name) => !Object.hasOwn(row, name))) {
      throw new Error(`Unexpected fields for ${table.name}: ${Object.keys(row).join(", ")}`);
    }
    const key = JSON.stringify(table.primaryKey.map((name) => row[name]));
    const values = names.map((name) => row[name]);
    if (unique.has(key) && !isDeepStrictEqual(unique.get(key), values)) {
      throw new Error(`Conflicting source records for ${table.name} ${key}; resolve the source version first`);
    }
    unique.set(key, values);
  }

  const placeholders = "(" + names.map(() => "?").join(", ") + ")";
  const records = [...unique.values()];
  const batchSize = 64;
  for (let offset = 0; offset < records.length; offset += batchSize) {
    const batch = records.slice(offset, offset + batchSize);
    await db.run(`INSERT OR REPLACE INTO ${table.name} VALUES ${batch.map(() => placeholders).join(", ")}`,
      ...bindParameters(batch.flat()));
  }
}

export function tableEntry(table: TableContract, paths: string[], root: string, count: number): TableDeclaration {
  return {
    layer: table.layer, primary_key: table.primaryKey, columns: table.columns.map(columnMetadata),
    row_count: count, files: Object.fromEntries(paths.map((path) => [relative(root, path), sha256(path)])),
  };
}
