import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, renameSync, rmSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { isDeepStrictEqual, parseArgs } from "node:util";
import type { DuckDBConnection } from "@duckdb/node-api";
import { CORE_HOURS, CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE, hourStart } from "../contracts/constants.js";
import { DataClassification, LocationType } from "../contracts/enums.js";
import { TABLES, TYPE_MAPPINGS, columnMetadata, sparkSchema } from "../contracts/schemas.js";
import type { TableContract } from "../contracts/schemas.js";
import { populateMarts } from "./marts.js";
import { Feed, auxiliaryWeather, eventRows, parseDate, parsePedestrian, pedigree, primaryWeather,
  transitHours, weekday } from "./normalization.js";
import type { RawEvent, SourceIdentity } from "./normalization.js";
import type { GenerationMetadata, SnapshotManifest, TableDeclaration } from "./ports.js";
import { FABRIC_MANIFEST, LOCAL_MANIFEST, bindParameters, connect, copyParquet, readJson, select, sha256, sqlString, writeJson } from "./storage.js";
import type { Cell, Row } from "./storage.js";

export const DEFAULT_SOURCE = fileURLToPath(new URL("../../data/fixtures/synthetic/lakehouse/", import.meta.url));

interface SourceInfo extends Omit<SourceIdentity, "source_id"> {
  domain: string;
  source_name: string;
  source_url: string;
}

type Inventory = Map<string, Map<string, boolean>>;
function provenanceRows(root: string, sources: Record<string, SourceInfo>, inventories: Inventory) {
  return Object.fromEntries(Object.entries(sources).map(([sourceId, info]) => {
    if (info.data_classification !== DataClassification.SYNTHETIC_FIXTURE) {
      throw new Error(`Fixture build requires synthetic classification: ${sourceId}`);
    }
    // Preserve the v1 receipt hash encoding, including the spaces between JSON items.
    const files = inventories.get(sourceId) ?? new Map<string, boolean>();
    const inventory = [...files.keys()].sort().map((path) => {
      const digest = files.get(path) ? sha256(join(root, path)) : null;
      return `[${JSON.stringify(path)}, ${JSON.stringify(digest)}]`;
    });
    const contentHash = createHash("sha256").update(`[${inventory.join(", ")}]`).digest("hex");
    return [sourceId, {
      ...info, source_id: sourceId, license_note: "Anonymous synthetic test data",
      attribution_text: info.source_name, content_sha256: contentHash,
      notes: "Hash of sorted input paths and SHA-256 digests; null denotes a missing original.",
    }];
  }));
}

interface LocationInput extends Row {
  longitude: number;
  latitude: number;
  location_id: string;
  location_type: string;
  supports_attributes: boolean | null;
}

export function silverRows(root: string): { rows: Record<string, Row[]>; generation: GenerationMetadata; inventories: Inventory } {
  const sources = readJson<Record<string, SourceInfo>>(join(root, "sources.json"));
  const calendar = readJson<{ dates: string[]; national_holidays: string[] }>(join(root, "calendar.json"));
  const weather = readJson<{
    station_id: string; station_name?: string; primary_source_id: string;
    auxiliary_station_id: string; auxiliary_date_jst: string;
  }>(join(root, "weather/config.json"));
  const catalog = readJson<{ feeds: { uid: string; source_id: string; directory: string }[] }>(
    join(root, "transit/catalog.json"),
  );
  const receipts = readJson<{ http_status: number; path: string; date_jst: string; location_id: string }[]>(
    join(root, "pedestrian/receipts.json"),
  );
  const inventories: Inventory = new Map();
  function inventory(sourceId: string, path: string, present = true) {
    const files = inventories.get(sourceId) ?? new Map<string, boolean>();
    if (files.has(path) && files.get(path) !== present) throw new Error(`Conflicting acquisition receipt for ${path}`);
    files.set(path, present);
    inventories.set(sourceId, files);
  }

  inventory("locations", "locations.json");
  inventory("clock", "calendar.json");
  inventory("schedule-catalog", "transit/catalog.json");
  inventory("events", "events.json");
  inventory("weather-primary", "weather/primary.csv");
  inventory("weather-primary", "weather/config.json");
  inventory("weather-auxiliary", "weather/auxiliary.csv");
  inventory("weather-auxiliary", "weather/config.json");
  for (const receipt of receipts) {
    if (receipt.http_status !== 200 && receipt.http_status !== 404) {
      throw new Error(`Unsupported pedestrian acquisition status: ${receipt.http_status}`);
    }
    inventory("passages", receipt.path, receipt.http_status === 200);
  }
  for (const entry of catalog.feeds) {
    const dir = join(root, "transit", entry.directory);
    for (const file of readdirSync(dir).filter((file) => file.endsWith(".txt"))) {
      inventory(entry.source_id, relative(root, join(dir, file)));
    }
  }

  const provenance = provenanceRows(root, sources, inventories);
  const locations = readJson<LocationInput[]>(join(root, "locations.json"))
    .map((row) => ({ ...row, ...pedigree(provenance.locations) }));
  const locationById = new Map(locations.map((row) => [row.location_id, row]));
  const pedestrian = receipts.flatMap((receipt) => {
    const location = locationById.get(receipt.location_id);
    if (!location) throw new Error(`Unknown pedestrian location: ${receipt.location_id}`);
    return parsePedestrian(receipt.http_status === 200 ? join(root, receipt.path) : null,
      parseDate(receipt.date_jst), location, provenance.passages);
  });
  const primary = primaryWeather(join(root, "weather/primary.csv"), weather.station_id,
    provenance[weather.primary_source_id], weather.station_name);
  const auxiliary = auxiliaryWeather(join(root, "weather/auxiliary.csv"), weather.auxiliary_station_id,
    parseDate(weather.auxiliary_date_jst), provenance["weather-auxiliary"]);
  const feeds = catalog.feeds.map((entry) => Feed.read(join(root, "transit", entry.directory),
    entry.uid, provenance[entry.source_id]));
  const days = [...new Set(calendar.dates.map(parseDate))].sort();
  const stops = new Map(locations.filter((row) => row.location_type === LocationType.TRAM_STOP)
    .map((row) => [row.location_id, row]));
  for (const feed of feeds) {
    for (const stop of feed.stops) {
      const location = stops.get(stop.stop_id);
      if (location?.longitude !== Number(stop.stop_lon) || location?.latitude !== Number(stop.stop_lat)) {
        throw new Error(`Inconsistent fixture coordinates for ${stop.stop_id} in ${feed.uid}`);
      }
    }
  }
  const transit = transitHours(feeds, days, [...stops.keys()], provenance["schedule-catalog"]);
  const [events, sessions] = eventRows(readJson<RawEvent[]>(join(root, "events.json")), provenance.events);
  const dateDimensionDays = new Set([
    ...days, ...[...primary, ...auxiliary, ...pedestrian].map((row) => String(row.observed_date_jst)),
    ...sessions.map((row) => String(row.session_date_jst)),
    ...sessions.flatMap((row) => row.baseline_date_jst === null ? [] : [String(row.baseline_date_jst)]),
  ]);
  return {
    inventories,
    rows: {
      dim_location: locations,
      dim_datetime_jst: datetimeRows([...dateDimensionDays].sort(), new Set(calendar.national_holidays)),
      dim_dataset_provenance: Object.values(provenance),
      fact_pedestrian_hourly: pedestrian,
      fact_transit_stop_hourly: transit,
      fact_weather_hourly: [...primary, ...auxiliary],
      dim_event: events,
      dim_event_session: sessions,
    },
    generation: {
      source_format: "anonymous-text-fixture", primary_weather_source_id: weather.primary_source_id,
      primary_weather_station_id: weather.station_id, transit_target_dates: days,
      transit_catalog_source_id: "schedule-catalog", calendar_source_id: "clock",
      transit_feeds: feeds.map((feed) => ({
        uid: feed.uid, start: feed.start, end: feed.end, agency_names: feed.agencyNames,
        route_types: [...new Set(feed.routes.map((route) => Number(route.route_type)))].sort((a, b) => a - b),
      })),
    },
  };
}

function datetimeRows(days: string[], holidays: Set<string>): Row[] {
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

export async function publish(outputDir: string, manifestName: string,
                       build: (staging: string) => Promise<SnapshotManifest>): Promise<string> {
  const target = resolve(outputDir);
  mkdirSync(dirname(target), { recursive: true });
  const output = join(realpathSync(dirname(target)), basename(target));
  const temp = mkdtempSync(join(dirname(output), `.${basename(output)}-`));
  const staging = join(temp, "snapshot");
  const manifestPath = join(output, manifestName);
  try {
    mkdirSync(staging);
    const manifest = await build(staging);
    writeJson(join(staging, manifestName), manifest);
    try {
      renameSync(staging, output);
    } catch (error) {
      if (!existsSync(manifestPath)) throw error;
      const files = [...Object.values(manifest.tables).flatMap((table) => Object.entries(table.files)),
        ...Object.entries(manifest.files ?? {})];
      if (!isDeepStrictEqual(readJson(manifestPath), manifest) || files.some(([file, digest]) => {
        const path = join(output, file);
        return !existsSync(path) || sha256(path) !== digest;
      })) {
        throw new Error(`${output} already contains a different or damaged snapshot`, { cause: error });
      }
    }
    return manifestPath;
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

export async function buildFixture(outputDir: string, sourceDir = DEFAULT_SOURCE): Promise<string> {
  const { rows, generation } = silverRows(resolve(sourceDir));
  return publish(outputDir, LOCAL_MANIFEST, async (staging) => {
    const connection = await connect([staging]);
    const { db } = connection;
    const tables: SnapshotManifest["tables"] = {};
    try {
      for (const table of Object.values(TABLES)) {
        await createTable(db, table);
        if (rows[table.name]) await upsert(db, table, rows[table.name]);
      }
      await populateMarts(db, generation.primary_weather_source_id, generation.primary_weather_station_id);
      for (const table of Object.values(TABLES)) {
        const path = join(staging, table.name + ".parquet");
        await copyParquet(db, `SELECT * FROM ${table.name} ORDER BY ${table.primaryKey.join(", ")}`, path);
        const [{ count }] = await select(db, `SELECT count(*) AS count FROM ${table.name}`);
        tables[table.name] = tableEntry(table, [path], staging, Number(count));
      }
      const [{ version }] = await select(db, "SELECT version() AS version");
      return {
        format: "duckdb-parquet", schema_version: SCHEMA_VERSION, timezone: TIMEZONE, crs: CRS,
        data_classification: DataClassification.SYNTHETIC_FIXTURE, notes: [...GOVERNANCE_NOTES],
        generation: { ...generation, duckdb_version: String(version).replace(/^v/, "") }, tables,
      };
    } finally {
      connection.close();
    }
  });
}

export async function exportFabricSnapshot(localDir: string, outputDir: string,
                                           { parts = 2 }: { parts?: number } = {}): Promise<string> {
  if (!Number.isSafeInteger(parts) || parts < 1) throw new Error("parts must be a positive integer");
  const local = realpathSync(localDir);
  const manifest = readJson<SnapshotManifest>(join(local, LOCAL_MANIFEST));
  return publish(outputDir, FABRIC_MANIFEST, async (staging) => {
    const connection = await connect([local, staging]);
    const { db } = connection;
    const tables: SnapshotManifest["tables"] = {};
    try {
      for (const table of Object.values(TABLES)) {
        const dir = join(staging, "tables", table.name);
        mkdirSync(dir, { recursive: true });
        const file = table.name + ".parquet";
        const path = join(local, file);
        const summary = manifest.tables[table.name];
        if (sha256(path) !== summary.files[file]) throw new Error(`Local snapshot hash mismatch: ${path}`);
        const orderBy = table.primaryKey.join(", ");
        const partCount = Math.min(parts, Math.max(1, summary.row_count));
        const paths: string[] = [];
        for (let part = 0; part < partCount; part++) {
          const target = join(dir, `part-${String(part).padStart(5, "0")}-snapshot.parquet`);
          await copyParquet(db, `
            SELECT * EXCLUDE (_part_row) FROM (
              SELECT *, row_number() OVER (ORDER BY ${orderBy}) - 1 AS _part_row
              FROM read_parquet(${sqlString(path)})
            ) WHERE _part_row % ${partCount} = ${part}
            ORDER BY ${orderBy}
          `, target);
          paths.push(target);
        }
        tables[table.name] = {
          ...tableEntry(table, paths, staging, summary.row_count),
          delta: { version: 0, schemaString: JSON.stringify(sparkSchema(table.name)) },
        };
      }
      return { ...manifest, format: "fabric-lakehouse-parquet", tables };
    } finally {
      connection.close();
    }
  });
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values: { output, source, fabric } } = parseArgs({
      options: { output: { type: "string" }, source: { type: "string" }, fabric: { type: "string" } },
    });
    if (!output) throw new Error("Usage: fixture:build --output <dir> [--source <dir>] [--fabric <dir>]");
    console.log(await buildFixture(output, source));
    if (fabric) console.log(await exportFabricSnapshot(output, fabric));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
