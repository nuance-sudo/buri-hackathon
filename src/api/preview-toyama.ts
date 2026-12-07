import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { DuckDBParquetAdapter } from "../adapters/duckdb-local.js";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import { createTable, publish, tableEntry } from "../adapters/fixture-builder.js";
import { loadLocalExtensions } from "../adapters/local-extensions.js";
import { populateMarts } from "../adapters/marts.js";
import { FABRIC_MANIFEST, LOCAL_MANIFEST, connect, copyParquet, select, sqlString, writeJson } from "../adapters/storage.js";
import type { Row } from "../adapters/storage.js";
import type { SnapshotManifest } from "../adapters/ports.js";
import { CORE_HOURS, CRS, GOVERNANCE_NOTES, SCHEMA_VERSION, TIMEZONE, hourStart } from "../contracts/constants.js";
import { TABLES, TYPE_MAPPINGS } from "../contracts/schemas.js";
import { startLocalServer } from "./local-server.js";

type DayHours = Record<string, Record<string, (number | null)[]>>;
type PrototypePedestrians = {
  sites: { id: string; name: string; areaId: string; position: [number, number]; precision: string; basisNote: string }[];
  counts: DayHours;
  unannotatedZeroHours: Record<string, Record<string, number[]>>;
};

function prototypeJson<T>(html: string, id: string): { data: T; hash: string } {
  const content = html.match(new RegExp(`<script type="application/json" id="${id}">([\\s\\S]+?)</script>`))?.[1];
  if (!content) throw new Error(`Missing ${id} in map prototype`);
  return { data: JSON.parse(content), hash: createHash("sha256").update(content).digest("hex") };
}

async function prototypeSnapshot(html: string, output: string) {
  if (existsSync(join(output, LOCAL_MANIFEST))) return;
  const { data: pedestrian, hash: pedestrianHash } = prototypeJson<PrototypePedestrians>(html, "pedestrian-data");
  const { data: weather, hash: weatherHash } = prototypeJson<Record<string, string[][]>>(html, "calendar-weather");
  const holidayBlock = html.match(/const holidayNames = \{([^}]+)\}/)?.[1];
  if (!holidayBlock) throw new Error("Missing holiday calendar in map prototype");
  const holidays = new Set([...holidayBlock.matchAll(/'(\d{4}-\d{2}-\d{2})':/g)].map((match) => match[1]));
  const classifications = ["observed", "estimated"] as const;
  const datasetVersion = "map-prototype-2026";
  const fetchedAt = "2026-12-06T00:00:00+09:00";
  const notes = "地図プロトタイプ収録データからのローカルプレビュー。時別の人流・気象は収録範囲の 05–23 時。";
  const governance = (source_id: string, data_classification: typeof classifications[number]) =>
    ({ source_id, data_classification, dataset_version: datasetVersion, fetched_at_jst: fetchedAt });
  const source = (id: string, domain: string, name: string, url: string, hash: string, classification: typeof classifications[number]) =>
    ({ ...governance(id, classification), domain, source_name: name, source_url: url, content_sha256: hash,
      attribution_text: name, license_note: "出典を表示し、プロトタイプ収録分をローカルで使用", notes });
  const passages = governance("prototype-pedestrian", "observed");
  const met = governance("prototype-weather", "observed");
  const stations = governance("prototype-locations", "estimated");
  const stationId = "47607";
  const nullableCounts = Object.fromEntries(TABLES.fact_pedestrian_hourly.columns.filter((field) => field.nullable)
    .map((field) => [field.name, null]));
  const rows: Record<string, Row[]> = {
    dim_dataset_provenance: [
      source(passages.source_id, "pedestrian", "富山市 AI カメラ", "https://www.city.toyama.lg.jp/", pedestrianHash, "observed"),
      source(stations.source_id, "location", "富山市 AI カメラ位置（参照座標）", "https://www.city.toyama.lg.jp/", pedestrianHash, "estimated"),
      source(met.source_id, "weather", "気象庁 富山地方気象台（47607）", "https://www.data.jma.go.jp/risk/obsdl/", weatherHash, "observed"),
      source("prototype-calendar", "calendar", "内閣府 国民の祝日", "https://www8.cao.go.jp/chosei/shukujitsu/gaiyou.html",
        createHash("sha256").update(holidayBlock).digest("hex"), "observed"),
    ],
    dim_location: pedestrian.sites.map((site) => ({
      ...stations, location_id: site.id, location_type: "camera", display_name: site.name, area_id: site.areaId,
      crs: CRS, longitude: site.position[0], latitude: site.position[1], coordinate_precision: site.precision,
      coordinate_basis_note: site.basisNote, camera_count: null, schema_variant: null, supports_attributes: null,
      direction_breakdown_type: null,
    })),
    dim_datetime_jst: Object.keys(pedestrian.counts).flatMap((day) => {
      const dow = new Date(day + "T00:00:00Z").getUTCDay();
      const weekend = dow === 0 || dow === 6;
      const holiday = holidays.has(day);
      return Array.from({ length: 24 }, (_, hour) => ({
        observed_at_jst: hourStart(day, hour), date_jst: day, hour_jst: hour, day_of_week_iso: dow || 7,
        day_of_week_ja: "日月火水木金土"[dow], is_weekend: weekend, is_national_holiday: holiday,
        calendar_day_type: weekend || holiday ? "weekend_holiday" : "weekday", is_core_observation_hour: hour >= 5,
      }));
    }),
    fact_pedestrian_hourly: Object.entries(pedestrian.counts).flatMap(([day, sites]) =>
      Object.entries(sites).flatMap(([id, values]) => values.map((value, index) => {
        const hour = CORE_HOURS[index];
        const zeroWarning = pedestrian.unannotatedZeroHours[day]?.[id]?.includes(hour);
        return { ...nullableCounts, ...passages, location_id: id, observed_date_jst: day, hour_jst: hour,
          observed_at_jst: hourStart(day, hour), passing_count: value, is_core_observation_hour: true,
          quality_flag: value === null ? "missing_source_file" : zeroWarning ? "all_zero_unannotated" : "ok" };
      }))),
    fact_weather_hourly: Object.entries(weather).flatMap(([day, values]) => values.flatMap((measurements, index) =>
      [["weather_label", "text"], ["air_temperature_c", "degC"], ["precipitation_mm", "mm"], ["sunshine_hours", "h"]]
        .map(([metric, unit], column) => {
          const raw = measurements[column];
          const numeric = raw?.trim() && raw !== "--" && Number.isFinite(Number(raw)) ? Number(raw) : null;
          return { ...met, station_id: stationId, observed_date_jst: day, hour_jst: CORE_HOURS[index],
            observed_at_jst: hourStart(day, CORE_HOURS[index]), metric_key: metric, value: column ? numeric : null,
            raw_value: raw ?? null, unit, time_semantics: column >= 2 ? "accumulated_hour_slot" : "instant_at_hour_start",
            quality_flag: column ? numeric === null ? "missing" : "normal" : raw ? "normal" : "missing",
            phenomenon_absent: null, homogeneity_number: null, is_primary_source: true };
        }))),
  };

  await publish(output, LOCAL_MANIFEST, async (staging) => {
    const { db, close } = await connect([staging]);
    const tables: SnapshotManifest["tables"] = {};
    try {
      for (const table of Object.values(TABLES)) {
        await createTable(db, table);
        if (!rows[table.name]?.length) continue;
        const file = join(staging, table.name + ".json");
        writeJson(file, rows[table.name]);
        const types = table.columns.map((column) => `${column.name}: ${sqlString(TYPE_MAPPINGS[column.logicalType].duckdb)}`);
        await db.run(`INSERT INTO ${table.name} BY NAME SELECT * FROM read_json(${sqlString(file)}, format='array', columns={${types.join(", ")}})`);
        unlinkSync(file);
      }
      await populateMarts(db, met.source_id, stationId);
      for (const table of Object.values(TABLES)) {
        const file = join(staging, table.name + ".parquet");
        await copyParquet(db, `SELECT * FROM ${table.name} ORDER BY ${table.primaryKey.join(", ")}`, file);
        const [{ count }] = await select(db, `SELECT count(*) AS count FROM ${table.name}`);
        tables[table.name] = tableEntry(table, [file], staging, Number(count));
      }
      return {
        format: "duckdb-parquet", schema_version: SCHEMA_VERSION, timezone: TIMEZONE, crs: CRS,
        data_classification: classifications, notes: [...GOVERNANCE_NOTES, notes], tables,
        generation: { source_format: "map-prototype-local-preview", primary_weather_source_id: met.source_id,
          primary_weather_station_id: stationId, transit_target_dates: [], transit_catalog_source_id: "prototype-calendar",
          calendar_source_id: "prototype-calendar", transit_feeds: [] },
      };
    } finally {
      close();
    }
  });
}

const { values } = parseArgs({ options: {
  port: { type: "string", default: "4174" },
  "from-prototype": { type: "boolean" },
} });
const port = Number(values.port);
if (!/^\d+$/.test(values.port!) || port > 65535) throw new Error("Expected --port from 0 to 65535");
const fabric = ".artifacts/real-2026-full/fabric-v2";
const preview = ".artifacts/preview";
const fromFabric = !values["from-prototype"] && existsSync(join(fabric, FABRIC_MANIFEST));
const meshGold = ".artifacts/issue-32/gold";
const urbanGold = ".artifacts/issue-33/gold";
if (!existsSync(meshGold) || !existsSync(urbanGold)) {
  console.warn("利用できる MESH＋／都市構造の Gold ディレクトリを読み込みます。欠けている特徴量は表示されません。");
}
const extensions = await loadLocalExtensions({
  "mesh-gold": existsSync(meshGold) ? meshGold : undefined,
  "urban-gold": existsSync(urbanGold) ? urbanGold : undefined,
  "parking-reference": "data/reference/toyama_municipal_parking_r6.json",
});
let directory = fabric;
if (!fromFabric) {
  const html = readFileSync("docs/map-prototype.html", "utf8");
  const version = createHash("sha256").update(html).digest("hex").slice(0, 12);
  directory = join(preview, version);
  await prototypeSnapshot(html, directory);
  console.log(`プロトタイプの収録データを使用 · ${directory}`);
}
const repository = fromFabric ? new FabricLakehouseSnapshotAdapter(directory, extensions)
  : new DuckDBParquetAdapter(directory, LOCAL_MANIFEST, extensions);
const { server, origin } = await startLocalServer({
  sourceMode: "local-duckdb",
  provider: { async getRepository() { return { version: fromFabric ? "toyama-fabric" : "toyama-prototype", repository }; } },
  logError: (error) => console.error(error),
}, { port, webRoot: resolve("apps/web/dist") });
console.log(origin);
const close = () => server.close(() => { void repository.close(); });
process.once("SIGTERM", close);
process.once("SIGINT", close);
