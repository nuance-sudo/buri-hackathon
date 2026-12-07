import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import type { ExtensionData } from "./extensions.js";
import { DuckDBParquetAdapter } from "./duckdb-local.js";
import { FABRIC_MANIFEST } from "./storage.js";

export class FabricLakehouseSnapshotAdapter extends DuckDBParquetAdapter {
  constructor(directory: string, extensions?: ExtensionData) {
    super(directory, FABRIC_MANIFEST, extensions);
  }

  protected override files(): Map<string, string[]> {
    const root = join(this.directory, "tables");
    if (!existsSync(root)) return new Map();
    return new Map(readdirSync(root, { withFileTypes: true }).filter((entry) => entry.isDirectory()).map(({ name }) => {
      const directory = join(root, name);
      const parts = readdirSync(directory, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /^part-.*\.parquet$/.test(entry.name))
        .map((entry) => join(directory, entry.name)).sort();
      return [name, parts];
    }));
  }
}
