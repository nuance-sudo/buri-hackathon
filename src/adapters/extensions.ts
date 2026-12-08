import { createHash } from "node:crypto";
import { CoordinatePrecision, DataClassification } from "../contracts/enums.js";
import { MUNICIPAL_PARKING_SCOPE, STATIC_FEATURE_TABLES } from "../contracts/static-features.js";
import type { StaticFeatureTable } from "../contracts/static-features.js";
import type { ParkingFacility, Provenance, TramNetwork } from "../contracts/models.js";
import type { SnapshotMetadata } from "./ports.js";
import { checkRow } from "./row-contract.js";
import { SnapshotIntegrityError } from "./snapshot-errors.js";
import type { Row } from "./storage.js";
import { provenanceKey } from "./table-repository.js";

export const EXTENSION_NAMES = Object.keys(STATIC_FEATURE_TABLES) as StaticFeatureTable[];
export const TRAM_NETWORK_UNAVAILABLE = "このスナップショットには路面電車の路線形状が含まれていません";
export const EXTENSION_UNAVAILABLE = "このスナップショットには準静的都市特徴量が含まれていません";
export const MESH_NOTE = "人口は 250m メッシュの円内面積按分。秘匿・未掲載は欠測として扱い、施設圏被覆率は公表範囲による下限です。";
export const URBAN_NOTE = "道路交通量は2021年度の照合済み参照区間の公表値です。観測区分と参照点までの直線距離を付記します。";

type Attribution = Pick<Provenance, "sourceName" | "sourceUrl" | "attributionText" | "licenseNote">;
const mesh: Attribution = {
  sourceName: "富山市 都市オープンデータサイト MESH＋",
  sourceUrl: "https://www.city.toyama.lg.jp/shisei/machizukuri/1015125/1014857.html",
  attributionText: "富山市 MESH＋の人口分布・社会増減・商業圏域・公共施設圏域の公表集計値を TOYAMA PULSE が加工",
  licenseNote: "公表集計値を使用。原本 KML・スタイルは配布対象外。都市関連メッシュの旧版カタログとは別資料。",
};
const urban: readonly Attribution[] = [
  { sourceName: "Overture Maps Places", sourceUrl: "https://docs.overturemaps.org/attribution/",
    attributionText: "Overture Maps Foundation と各提供元の Places を TOYAMA PULSE が集計",
    licenseNote: "CDLA-Permissive-2.0 / Apache-2.0 / CC0-1.0（提供元別）" },
  { sourceName: "Overture Maps Transportation", sourceUrl: "https://opendatacommons.org/licenses/odbl/1-0/",
    attributionText: "© OpenStreetMap contributors, Overture Maps Foundation。道路延長を TOYAMA PULSE が集計",
    licenseNote: "ODbL 1.0" },
  { sourceName: "国土交通省 令和3年度全国道路・街路交通情勢調査",
    sourceUrl: "https://www.mlit.go.jp/road/census/r3/",
    attributionText: "一般交通量調査の箇所別基本表・時間帯別交通量表（富山県）を TOYAMA PULSE が加工",
    licenseNote: "公共データ利用規約 PDL 1.0" },
  { sourceName: "富山市 令和6年度市営駐車場決算",
    sourceUrl: "https://www.city.toyama.lg.jp/_res/projects/default_project/_page_/001/007/232/r6ippantokkai.pdf#page=63",
    attributionText: "富山市令和6年度決算資料 p.63 の市営駐車場を TOYAMA PULSE が転記・集計",
    licenseNote: MUNICIPAL_PARKING_SCOPE },
];

export interface ExtensionData {
  tables: Partial<Record<StaticFeatureTable, Row[]>>;
  parkingFacilities?: readonly ParkingFacility[];
  tramNetwork?: TramNetwork;
}

export function tramNetworkProvenance(network: TramNetwork): Provenance {
  const { sourceId, sourceName, sourceUrl, datasetVersion, fetchedAtJst, licenseNote, attributionText, dataClassification } = network;
  return {
    sourceId, sourceName, sourceUrl, datasetVersion, fetchedAtJst, licenseNote, attributionText, dataClassification,
    domain: "transit_network",
    contentSha256: createHash("sha256").update(JSON.stringify(network) + "\n").digest("hex"),
    notes: "SHA-256 は加工済みの路線形状に対応します。",
  };
}

function requireValid(condition: unknown, message: string): asserts condition {
  if (!condition) throw new SnapshotIntegrityError(message);
}

export function validateExtensionRows(name: StaticFeatureTable, value: unknown,
  classification?: SnapshotMetadata["data_classification"]): Row[] {
  requireValid(Array.isArray(value), `Expected rows for ${name}`);
  const table = STATIC_FEATURE_TABLES[name];
  const sources = new Map<string, Row>();
  const keys = new Set<string>();
  for (const row of value) {
    requireValid(row && typeof row === "object" && !Array.isArray(row) &&
      Object.keys(row).length === table.columns.length, `Invalid columns for ${name}`);
    const version = provenanceKey(row.source_id, row.dataset_version);
    requireValid(typeof row.source_id === "string" && row.source_id.trim() &&
      typeof row.dataset_version === "string" && row.dataset_version.trim(), `Invalid source version for ${name}`);
    if (!sources.has(version)) sources.set(version, row);
    checkRow(table, row, sources, classification, (_category, field, message) => {
      throw new SnapshotIntegrityError(`${name}.${field}: ${message}`);
    });
    const key = JSON.stringify(table.primaryKey.map((field) => row[field]));
    requireValid(!keys.has(key), `Duplicate natural key in ${name}`);
    keys.add(key);
    if (name === "gold_location_urban_structure") {
      const counts = row.census_nearest_hourly_json;
      if (counts !== null) {
        let hours: unknown;
        try { hours = JSON.parse(counts); } catch { /* Validation below reports the field. */ }
        requireValid(Array.isArray(hours) && hours.length === 24 &&
          hours.every((hour) => hour === null || (Number.isSafeInteger(hour) && hour >= 0)),
        `${name}.census_nearest_hourly_json: expected 24 counts or nulls`);
      }
    }
  }
  return value;
}

export function validateParking(value: unknown): ParkingFacility[] {
  requireValid(Array.isArray(value) && value.length <= 4, "Invalid municipal parking reference");
  const ids = new Set<string>();
  return value.map((site) => {
    requireValid(site && typeof site.id === "string" && site.id.trim() && !ids.has(site.id) &&
      typeof site.name === "string" && site.name.trim() &&
      Number.isFinite(site.longitude) && Math.abs(site.longitude) <= 180 &&
      Number.isFinite(site.latitude) && Math.abs(site.latitude) <= 90 &&
      Object.values(CoordinatePrecision).includes(site.coordinatePrecision) &&
      Number.isSafeInteger(site.capacity) && site.capacity >= 0 &&
      Number.isSafeInteger(site.annualUsage) && site.annualUsage >= 0, "Invalid municipal parking facility");
    ids.add(site.id);
    const { id, name, longitude, latitude, coordinatePrecision, capacity, annualUsage } = site;
    return { id, name, longitude, latitude, coordinatePrecision, capacity, annualUsage };
  });
}

export function extensionProvenance(name: StaticFeatureTable, rows: readonly Row[]): Provenance[] {
  const versions = new Map<string, Row[]>();
  for (const row of rows) {
    const key = provenanceKey(row.source_id, row.dataset_version);
    const previous = versions.get(key);
    if (previous) previous.push(row);
    else versions.set(key, [row]);
  }
  const fields = STATIC_FEATURE_TABLES[name].columns.map((field) => field.name);
  return [...versions.values()].flatMap((group) => {
    const row = group[0];
    const synthetic = row.data_classification === DataClassification.SYNTHETIC_FIXTURE;
    const sources = synthetic ? [{
      sourceName: "Synthetic urban context", sourceUrl: "",
      attributionText: "Synthetic urban context", licenseNote: "匿名合成 fixture",
    }] : name === "gold_location_urban_structure" ? urban : [mesh];
    const contentSha256 = createHash("sha256")
      .update(JSON.stringify(group.map((record) => fields.map((field) => record[field])))).digest("hex");
    return sources.map((source, index) => ({
      ...source, sourceId: sources.length === 1 ? String(row.source_id) : `${row.source_id}:${index + 1}`,
      datasetVersion: String(row.dataset_version), domain: name, fetchedAtJst: String(row.fetched_at_jst),
      dataClassification: row.data_classification as DataClassification, contentSha256,
      notes: "SHA-256 は加工済みの拡張行に対応します。",
    }));
  });
}
