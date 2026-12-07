import { dirname, resolve } from "node:path";
import { checkRow } from "../../adapters/row-contract.js";
import { connect, select, sqlString } from "../../adapters/storage.js";
import { provenanceKey } from "../../adapters/table-repository.js";
import { STATIC_FEATURE_TABLES, URBAN_TABLE } from "../../contracts/static-features.js";
import type { UrbanRow } from "./features.js";

const table = STATIC_FEATURE_TABLES[URBAN_TABLE];

/** Read a local Gold Parquet snapshot for the forecast as-of join. */
export async function readUrbanStructureParquet(file: string): Promise<UrbanRow[]> {
  const path = resolve(file);
  const { db, close } = await connect([dirname(path)]);
  try {
    const rows = await select(db, `SELECT * FROM read_parquet(${sqlString(path)}) ORDER BY ${table.primaryKey.join(", ")}`);
    const provenance = new Map(rows.map((row) => [provenanceKey(row.source_id, row.dataset_version), row]));
    const keys = new Set<string>();
    for (const row of rows) {
      const key = JSON.stringify(table.primaryKey.map((field) => row[field]));
      if (Object.keys(row).length !== table.columns.length || keys.has(key)) {
        throw new Error(`Invalid or duplicate urban structure row: ${key}`);
      }
      keys.add(key);
      checkRow(table, row, provenance, undefined, (kind, field, reason) => {
        throw new Error(`${kind}: ${field}: ${reason}`);
      });
    }
    return rows as unknown as UrbanRow[];
  } finally {
    close();
  }
}
