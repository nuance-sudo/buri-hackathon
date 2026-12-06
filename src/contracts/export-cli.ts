import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { writeJson } from "../adapters/storage.js";
import { BRONZE_RECEIPT, TABLES, TYPE_MAPPINGS, jsonSchema, sparkSchema } from "./schemas.js";

try {
  const { values: { output } } = parseArgs({ options: { output: { type: "string" } } });
  if (!output) throw new Error("Usage: contract:export --output <dir>");
  mkdirSync(output, { recursive: true });
  for (const table of [BRONZE_RECEIPT.name, ...Object.keys(TABLES)]) {
    writeJson(join(output, `${table}.schema.json`), jsonSchema(table));
    writeJson(join(output, `${table}.spark.json`), sparkSchema(table));
  }
  writeJson(join(output, "type-mappings.json"), TYPE_MAPPINGS);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
}
