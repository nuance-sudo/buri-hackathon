import { readdirSync, realpathSync } from "node:fs";
import { basename, join, relative } from "node:path";
import type { DuckDBConnection } from "@duckdb/node-api";
import { DataClassification } from "../contracts/enums.js";
import { SnapshotIntegrityError } from "./snapshot-errors.js";
import { validateTramNetwork } from "../contracts/tram-network.js";
import type { ExtensionData } from "./extensions.js";
import { TABLES } from "../contracts/schemas.js";
import type { PartDescription, ParquetNode, SnapshotManifest, TableDescriptions } from "./ports.js";
import { LOCAL_MANIFEST, connect, readJson, select, sha256 } from "./storage.js";
import type { Cell, Row } from "./storage.js";
import { TableAnalyticsRepository } from "./table-repository.js";
import type { Filter } from "./table-repository.js";

export { provenanceKey } from "./table-repository.js";

type Connection = Awaited<ReturnType<typeof connect>>;

export class DuckDBParquetAdapter extends TableAnalyticsRepository {
  readonly directory: string;
  private readonly manifest: SnapshotManifest;
  private connection?: Promise<Connection>;
  private pending = Promise.resolve();
  private closed = false;

  constructor(directory: string, manifestFile = LOCAL_MANIFEST, extensions?: ExtensionData) {
    const root = realpathSync(directory);
    const manifest = readJson<SnapshotManifest>(join(root, manifestFile));
    const { tables: _tables, ...metadata } = manifest;
    if (metadata.data_classification === DataClassification.SYNTHETIC_FIXTURE &&
        (Object.values(extensions?.tables ?? {}).some((rows) =>
          rows.some((row) => row.data_classification !== DataClassification.SYNTHETIC_FIXTURE)) ||
          extensions?.parkingFacilities?.some((facility) => facility.coordinatePrecision !== "synthetic_reference"))) {
      throw new SnapshotIntegrityError("Synthetic snapshot contains non-synthetic extension data");
    }
    if (extensions?.tramNetwork) {
      try {
        validateTramNetwork(extensions.tramNetwork, metadata.data_classification);
      } catch (cause) {
        throw new SnapshotIntegrityError("Invalid local tram network", { cause });
      }
    }
    super(metadata, extensions);
    this.directory = root;
    this.manifest = manifest;
  }

  async close(): Promise<void> {
    if (this.closed) return;
    this.closed = true;
    await this.pending;
    // Failed opens clean up in connect().
    const connection = await this.connection?.catch(() => undefined);
    connection?.close();
  }

  protected files(): Map<string, string[]> {
    return new Map(readdirSync(this.directory, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".parquet"))
      .map(({ name }) => [basename(name, ".parquet"), [join(this.directory, name)]]));
  }

  private withDatabase<T>(operation: (db: DuckDBConnection) => Promise<T>): Promise<T> {
    if (this.closed) return Promise.reject(new Error("Snapshot adapter is closed"));
    const queued = this.pending.then(async () => {
      const { db } = await (this.connection ??= connect([this.directory]));
      return operation(db);
    });
    this.pending = queued.then(() => undefined, () => undefined);
    return queued;
  }

  private async physicalPart(db: DuckDBConnection, file: string): Promise<PartDescription> {
    const schema = await select(db, `
      SELECT name, type, repetition_type, num_children, converted_type, logical_type FROM parquet_schema(?)
    `, [file]);
    const columns = await select(db, "DESCRIBE SELECT * FROM read_parquet(?)", [file]);
    const [{ n }] = await select(db, `
      SELECT sum(row_group_num_rows) AS n FROM (
        SELECT DISTINCT row_group_id, row_group_num_rows FROM parquet_metadata(?)
      )
    `, [file]);
    return {
      columns: columns.map((row) => ({ column_name: String(row.column_name), column_type: String(row.column_type) })),
      parquet_schema: schema as unknown as ParquetNode[],
      row_count: Number(n ?? 0),
      sha256: sha256(file),
    };
  }

  async describeTables(): Promise<TableDescriptions> {
    const actual = this.files();
    const declared = this.manifest.tables ?? {};
    return this.withDatabase(async (db) => {
      const entries = [];
      for (const name of [...new Set([...actual.keys(), ...Object.keys(declared)])].sort()) {
        const parts = [];
        for (const file of actual.get(name) ?? []) {
          let part: PartDescription;
          try {
            part = await this.physicalPart(db, file);
          } catch (error) {
            part = { error: error instanceof Error ? error.message : String(error) };
          }
          parts.push([relative(this.directory, file), part]);
        }
        entries.push([name, { declared: Object.hasOwn(declared, name) ? declared[name] : undefined,
          parts: Object.fromEntries(parts) }]);
      }
      return Object.fromEntries(entries);
    });
  }

  protected override async selectRows(table: string, filters: Filter[] = [], orderBy?: readonly string[], columns?: readonly string[]): Promise<Row[]> {
    if (!Object.hasOwn(TABLES, table)) throw new Error(`Unknown analytical table: ${table}`);
    const files = this.files().get(table);
    if (!files?.length) throw new Error(`Snapshot table ${table} has no Parquet parts`);
    const predicates: string[] = [];
    const params: Cell[] = [files];
    for (const [column, operator, value] of filters) {
      if (value == null) continue;
      predicates.push(`${column} ${operator} ?`);
      params.push(value);
    }
    const where = predicates.length ? " WHERE " + predicates.join(" AND ") : "";
    const order = (orderBy ?? TABLES[table].primaryKey).join(", ");
    return this.withDatabase((db) => select(db, `SELECT ${columns?.join(", ") ?? "*"} FROM read_parquet(?)${where} ORDER BY ${order}`, params));
  }

}
