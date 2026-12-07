import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { connect, copyParquet, sqlString, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import { jsonSchema, sparkSchema, TYPE_MAPPINGS } from "../contracts/schemas.js";
import type { TableContract } from "../contracts/schemas.js";

export function exportFeatureContracts(output: string, tables: readonly TableContract[]) {
  mkdirSync(output, { recursive: true });
  for (const table of tables) {
    writeJson(join(output, `${table.name}.schema.json`), jsonSchema(table));
    writeJson(join(output, `${table.name}.spark.json`), sparkSchema(table));
  }
  writeJson(join(output, "type-mappings.json"), TYPE_MAPPINGS);
}

export async function writeFeatureParquet(table: TableContract, rows: Row[], output: string) {
  const { name } = table;
  const { db, close } = await connect([output]);
  try {
    const columns = table.columns.map((column) => ({
      ...column, duckdb: TYPE_MAPPINGS[column.logicalType].duckdb,
    }));
    const file = join(output, `${name}.json`);
    writeJson(file, rows);
    const ddl = columns.map(({ name, duckdb, nullable }) => `${name} ${duckdb}${nullable ? "" : " NOT NULL"}`);
    const types = columns.map(({ name, duckdb }) => `${name}: ${sqlString(duckdb)}`);
    const key = table.primaryKey.join(", ");
    await db.run(`CREATE TABLE ${name} (${ddl.join(", ")}, PRIMARY KEY (${key}))`);
    await db.run(`INSERT INTO ${name} SELECT * FROM read_json(${sqlString(file)}, format='array', columns={${types.join(", ")}})`);
    await copyParquet(db, `SELECT * FROM ${name} ORDER BY ${key}`, join(output, `${name}.parquet`));
  } finally {
    close();
  }
}
