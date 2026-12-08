import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join, dirname, resolve } from "node:path";
import { isJstTimestamp } from "../contracts/dates.js";
import { STATIC_FEATURE_TABLES } from "../contracts/static-features.js";
import type { StaticFeatureTable } from "../contracts/static-features.js";
import { loadLocalExtensions } from "./local-extensions.js";
import type { ExtensionOptions } from "./local-extensions.js";
import { TABLES } from "../contracts/schemas.js";
import {
  DELIVERY_FORMAT, DELIVERY_TABLES, DeliverySnapshotAdapter, POINTER_KEY, digest, manifestKey, parkingKey, tableKey, tramNetworkKey,
} from "./delivery-repository.js";
import type { DeliveryManifest, SnapshotPointer } from "./delivery-repository.js";
import { DuckDBParquetAdapter } from "./duckdb-local.js";
import { FabricLakehouseSnapshotAdapter } from "./fabric-snapshot.js";
import { FileSnapshotObjectStore } from "./local-snapshot-store.js";
import { FABRIC_MANIFEST } from "./storage.js";
import type { Row } from "./storage.js";

export { DeliverySnapshotAdapter };

export interface DeliveryExportOptions {
  version: string;
  publishedAtJst: string;
  format?: "duckdb" | "fabric" | "auto";
  extensions?: ExtensionOptions;
}

async function sourceAdapter(directory: string, format: DeliveryExportOptions["format"]) {
  if (format === "auto" || format === undefined) {
    try {
      await readFile(join(directory, FABRIC_MANIFEST));
      format = "fabric";
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "ENOENT")) throw error;
      format = "duckdb";
    }
  }
  if (format === "fabric") return new FabricLakehouseSnapshotAdapter(directory);
  if (format === "duckdb") return new DuckDBParquetAdapter(directory);
  throw new Error("Snapshot input format must be auto, duckdb or fabric");
}

function encodeRows(rows: readonly Row[], name: string): string {
  const columns = (TABLES[name] ?? STATIC_FEATURE_TABLES[name as StaticFeatureTable]).columns;
  const records = rows.map((row) => {
    if (Object.keys(row).length !== columns.length) throw new Error(`Invalid columns for ${name}`);
    const fields = columns.map(({ name: field }) => {
      const value = row[field];
      if (value === undefined || (typeof value === "number" && !Number.isFinite(value))) {
        throw new Error(`Invalid Parquet value for ${name}.${field}`);
      }
      const json = Object.is(value, -0) ? "-0" : JSON.stringify(value);
      return `${JSON.stringify(field)}:${json}`;
    });
    return `{${fields.join(",")}}`;
  });
  return `[${records.join(",")}]\n`;
}

export async function exportDeliverySnapshot(
  sourceDir: string, outputDir: string, { version, publishedAtJst, format, extensions }: DeliveryExportOptions,
): Promise<SnapshotPointer> {
  const pointer = { version, manifestKey: manifestKey(version), publishedAtJst };
  if (!isJstTimestamp(publishedAtJst)) throw new Error("Publication timestamp must be an ISO timestamp in JST");
  const output = resolve(outputDir);
  await mkdir(dirname(output), { recursive: true });
  const temporary = await mkdtemp(join(dirname(output), ".delivery-"));
  const stage = join(temporary, "snapshot");
  const files = new Map<string, string>();
  async function writeObject(key: string, json: string) {
    const bytes = Buffer.from(json);
    const path = join(stage, key);
    await mkdir(dirname(path), { recursive: true });
    await writeFile(path, bytes);
    const checksum = digest(bytes);
    files.set(key, checksum);
    return checksum;
  }

  try {
    const source = await sourceAdapter(sourceDir, format);
    try {
      const metadata = source.snapshotMetadata;
      const tables: DeliveryManifest["tables"] = {};
      const descriptions = await source.describeTables();
      for (const name of DELIVERY_TABLES) {
        const rows = await source.readTable(name);
        const { declared, parts } = descriptions[name] ?? {};
        if (!declared || declared.row_count !== rows.length ||
            Object.keys(declared.files).length !== Object.keys(parts).length ||
            Object.entries(parts).some(([path, part]) => !("sha256" in part) || part.sha256 !== declared.files[path])) {
          throw new Error(`Parquet source manifest differs from ${name}`);
        }
        const key = tableKey(version, name);
        tables[name] = { key, rowCount: rows.length, sha256: await writeObject(key, encodeRows(rows, name)) };
      }
      const extensionTables: NonNullable<DeliveryManifest["extensionTables"]> = {};
      const extras = await loadLocalExtensions(extensions ?? {});
      for (const [name, rows] of Object.entries(extras.tables)) {
        const key = tableKey(version, name);
        extensionTables[name] = { key, rowCount: rows.length, sha256: await writeObject(key, encodeRows(rows, name)) };
      }
      const parking = extras.parkingFacilities;
      const parkingReference = parking && {
        key: parkingKey(version), rowCount: parking.length,
        sha256: await writeObject(parkingKey(version), JSON.stringify(parking) + "\n"),
      };
      const tramNetwork = extras.tramNetwork && {
        key: tramNetworkKey(version), rowCount: 1,
        sha256: await writeObject(tramNetworkKey(version), JSON.stringify(extras.tramNetwork) + "\n"),
      };
      await writeObject(pointer.manifestKey, JSON.stringify({
        format: DELIVERY_FORMAT, schemaVersion: metadata.schema_version, snapshotVersion: version,
        timezone: metadata.timezone, crs: metadata.crs, dataClassification: metadata.data_classification,
        notes: metadata.notes, generation: metadata.generation, tables,
        ...(Object.keys(extensionTables).length ? { extensionTables } : {}),
        ...(parkingReference ? { parkingReference } : {}),
        ...(tramNetwork ? { tramNetwork } : {}),
      }) + "\n");
      await DeliverySnapshotAdapter.load(new FileSnapshotObjectStore(stage), version);
      await writeObject(POINTER_KEY, JSON.stringify(pointer) + "\n");
    } finally {
      await source.close();
    }
    try {
      await rename(stage, output);
    } catch (error) {
      if (!(error instanceof Error && "code" in error && ["EEXIST", "ENOTEMPTY"].includes(String(error.code)))) throw error;
      const existing = new FileSnapshotObjectStore(output);
      for (const [key, checksum] of files) {
        if (digest(await existing.getObject(key)) !== checksum) {
          throw new Error(`Output already contains a different or damaged snapshot: ${output}`, { cause: error });
        }
      }
    }
    return pointer;
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}
