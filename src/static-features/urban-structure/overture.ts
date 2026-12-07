import { DuckDBInstance } from "@duckdb/node-api";
import { existsSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import { connect, copyParquet, select, sha256, sqlString, writeJson, readJson } from "../../adapters/storage.js";
import type { ReferenceLocation } from "../features.js";
import { metersPerDegree } from "../geometry.js";
import type { Place, Road } from "./features.js";

export const RELEASE = "2026-11-18.0";
const STAC = "https://stac.overturemaps.org";
const S3 = "https://overturemaps-us-west-2.s3.us-west-2.amazonaws.com";
export const BBOX = [137.19, 36.67, 137.24, 36.72] as const;
const [west, south, east, north] = BBOX;
// Include a 15 m halo for boundary deduplication when checking camera coverage.
export function assertOvertureCoverage(cameras: ReferenceLocation[]) {
  for (const { longitude, latitude } of cameras) {
    const { xScale, yScale } = metersPerDegree(latitude);
    if (Math.min((longitude - west) * xScale, (east - longitude) * xScale,
      (latitude - south) * yScale, (north - latitude) * yScale) < 515) {
      throw new Error("Pinned bbox does not cover the 500 m circles and POI deduplication halo");
    }
  }
}
const overlap = `bbox.xmin <= ${east} AND bbox.xmax >= ${west} AND bbox.ymin <= ${north} AND bbox.ymax >= ${south}`;
const envelope = `ST_MakeEnvelope(${BBOX.join(",")})`;
const groupFilters = {
  food_drink: ["food_and_drink", "restaurant", "bar", "casual_eatery", "non_alcoholic_beverage_venue", "cafe"],
  retail: ["shopping"],
  public_culture: ["government_office", "community_center", "police_station", "fire_station", "library",
    "museum", "historic_site", "art_gallery", "arts_and_entertainment", "place_of_learning", "park"],
  other: ["travel_and_transportation", "lodging", "sports_and_recreation"],
};

function categoryFilter(categories: string[]) {
  const list = `[${categories.map(sqlString).join(",")}]`;
  return `(coalesce(list_has_any(taxonomy.hierarchy, ${list}), false)
    OR coalesce(list_contains(${list}, basic_category), false)
    OR coalesce(list_contains(${list}, taxonomy.primary), false))`;
}

export const jstNow = () => new Date(Date.now() + 9 * 3600_000).toISOString().replace("Z", "+09:00");

export async function download(url: string) {
  const response = await fetch(url, {
    headers: { "User-Agent": "TOYAMA-PULSE/issue-33 (official public data download)" },
    redirect: "error", signal: AbortSignal.timeout(90_000),
  });
  if (!response.ok) throw new Error(`HTTP ${response.status}: ${url}`);
  return { bytes: Buffer.from(await response.arrayBuffer()), last_modified: response.headers.get("last-modified") };
}

export interface ExtractReceipt {
  release: string;
  bbox: typeof BBOX;
  extracted_at_jst: string;
  index_sha256: string;
  latest_when_checked: string | null;
  assets: { collection: string; url: string }[];
  tables: Record<string, { rows: number; sha256: string }>;
}

function verifyExtract(root: string) {
  const receipt = readJson<ExtractReceipt>(join(root, "receipt.json"));
  if (receipt.release !== RELEASE || JSON.stringify(receipt.bbox) !== JSON.stringify(BBOX) ||
      sha256(join(root, "stac-index.parquet")) !== receipt.index_sha256 ||
      ["places", "transportation"].some((name) =>
        sha256(join(root, `${name}.parquet`)) !== receipt.tables[name]?.sha256)) {
    throw new Error("Overture extraction differs from its receipt");
  }
  return receipt;
}

export async function extractOverture(output: string, extensionDirectory?: string) {
  const target = resolve(output);
  if (existsSync(join(target, "receipt.json"))) return verifyExtract(target);
  const temp = mkdtempSync(join(target, ".extract-"));
  const index = join(temp, "stac-index.parquet");
  const catalog = join(temp, "catalog.json");
  try {
    writeFileSync(catalog, (await download(`${STAC}/catalog.json`)).bytes);
    const { links } = readJson<{ links: { href: string; latest?: boolean }[] }>(catalog);
    if (!links.some(({ href }) => href === `${STAC}/${RELEASE}/catalog.json`)) {
      throw new Error(`Pinned release ${RELEASE} is absent from current STAC. Use a verified cached extract.`);
    }
    writeFileSync(index, (await download(`${STAC}/${RELEASE}/collections.parquet`)).bytes);
    const instance = await DuckDBInstance.create(":memory:", {
      threads: "2", autoload_known_extensions: "false", autoinstall_known_extensions: "false",
      ...(extensionDirectory ? { extension_directory: resolve(extensionDirectory) } : {}),
    });
    try {
      const db = await instance.connect();
      try {
        for (const extension of ["httpfs", "spatial"]) {
          if (extensionDirectory) {
            await db.run(`LOAD ${extension}`);
          } else {
            const [{ version }] = await select(db, "SELECT version() AS version");
            const [{ platform }] = await select(db, "PRAGMA platform");
            if (typeof version !== "string" || !/^v\d+\.\d+\.\d+$/.test(version) ||
                typeof platform !== "string" || !/^[a-z0-9_]+$/.test(platform)) throw new Error("Unexpected DuckDB version/platform");
            const path = join(temp, `${extension}.duckdb_extension`);
            const { bytes } = await download(`https://extensions.duckdb.org/${version}/${platform}/${extension}.duckdb_extension.gz`);
            writeFileSync(path, gunzipSync(bytes));
            await db.run(`LOAD ${sqlString(path)}`);
          }
        }

        const items = await select(db, `SELECT collection, assets.aws.href AS url
          FROM read_parquet(${sqlString(index)})
          WHERE collection IN ('place', 'segment', 'building') AND ${overlap} ORDER BY collection, url`);
        const assets = items.map(({ collection, url }) => {
          if (typeof collection !== "string" || typeof url !== "string" ||
              !url.startsWith(`${S3}/release/${RELEASE}/`) || !url.endsWith(".parquet")) {
            throw new Error("Unexpected public S3 asset in pinned STAC");
          }
          return { collection, url };
        });
        const source = (collection: string) => {
          const paths = assets.filter((item) => item.collection === collection).map(({ url }) => sqlString(url));
          if (!paths.length) throw new Error(`No S3 assets for ${collection}`);
          return `read_parquet([${paths.join(",")}])`;
        };
        const places = `WITH public_places AS (
          SELECT id, geometry, confidence, basic_category, taxonomy.primary AS primary_category, version,
            list_sort(list_distinct(list_transform(sources, item -> item.dataset))) AS source_datasets,
            list_sort(list_distinct(list_transform(sources, item -> item.license))) AS source_licenses,
            CASE ${Object.entries(groupFilters).map(([name, categories]) =>
              `WHEN ${categoryFilter(categories)} THEN '${name}'`).join(" ")} END AS poi_group,
            nullif(trim(regexp_replace(lower(nfc_normalize(names.primary)), '\\s+', ' ', 'g')), '') AS name_token
          FROM ${source("place")}
          WHERE ${overlap} AND ST_Intersects(geometry, ${envelope})
            AND operating_status IS DISTINCT FROM 'permanently_closed'
        )
        SELECT * EXCLUDE (name_token), CASE WHEN name_token IS NOT NULL
          THEN dense_rank() OVER (ORDER BY name_token)::INTEGER END AS name_key
        FROM public_places WHERE poi_group IS NOT NULL ORDER BY id`;
        const roads = `SELECT id, geometry, coalesce(class, 'unknown') AS road_class, version,
          list_sort(list_distinct(list_transform(sources, item -> item.dataset))) AS source_datasets
          FROM ${source("segment")}
          WHERE ${overlap} AND subtype = 'road' AND ST_Intersects(geometry, ${envelope}) ORDER BY id`;
        const tables: ExtractReceipt["tables"] = {};
        for (const [name, query] of Object.entries({ places, transportation: roads })) {
          const path = join(temp, `${name}.parquet`);
          await copyParquet(db, query, path);
          const [{ n }] = await select(db, `SELECT count(*) AS n FROM read_parquet(${sqlString(path)})`);
          if (typeof n !== "number" || !n) throw new Error(`No ${name} in the pinned bbox`);
          tables[name] = { rows: n, sha256: sha256(path) };
        }
        const receipt: ExtractReceipt = {
          release: RELEASE, bbox: BBOX, extracted_at_jst: jstNow(), index_sha256: sha256(index),
          latest_when_checked: links.find((link) => link.latest)?.href ?? null, assets, tables,
        };
        for (const name of ["catalog.json", "stac-index.parquet", "places.parquet", "transportation.parquet"]) {
          renameSync(join(temp, name), join(target, name));
        }
        writeJson(join(temp, "receipt.json"), receipt);
        renameSync(join(temp, "receipt.json"), join(target, "receipt.json"));
        return receipt;
      } finally {
        db.closeSync();
      }
    } finally {
      instance.closeSync();
    }
  } finally {
    rmSync(temp, { recursive: true, force: true });
  }
}

// DuckDB's offline connection reads WKB from GeoParquet. Decode only the two geometry types in this release.
function wkb(hex: string, line: boolean) {
  const bytes = Buffer.from(hex, "hex");
  const little = bytes[0] === 1;
  if (!little && bytes[0] !== 0) throw new Error("Invalid WKB endianness");
  const uint = (i: number) => little ? bytes.readUInt32LE(i) : bytes.readUInt32BE(i);
  const number = (i: number) => little ? bytes.readDoubleLE(i) : bytes.readDoubleBE(i);
  if (uint(1) !== (line ? 2 : 1)) throw new Error("Unexpected Overture WKB geometry");
  const count = line ? uint(5) : 1;
  const offset = line ? 9 : 5;
  if (offset + count * 16 !== bytes.length) throw new Error("Invalid WKB length");
  return Array.from({ length: count }, (_, i) => [number(offset + 16 * i), number(offset + 8 + 16 * i)] as const);
}

export async function loadOverture(path: string) {
  const root = resolve(path);
  const receipt = verifyExtract(root);
  const { db, close } = await connect([root]);
  try {
    const placesPath = sqlString(join(root, "places.parquet"));
    const [{ unchecked }] = await select(db, `SELECT count(*) AS unchecked FROM read_parquet(${placesPath})
      WHERE coalesce(len(source_licenses), 0) = 0 OR NOT list_has_all(
        ['CDLA-Permissive-2.0', 'Apache-2.0', 'CC0-1.0'], source_licenses)`);
    if (unchecked !== 0) throw new Error("Overture Places extract contains unreviewed source licenses");
    const places = (await select(db, `SELECT id, poi_group, name_key, confidence, hex(geometry) AS wkb
      FROM read_parquet(${placesPath}) ORDER BY id`)).map((row): Place => {
      const [[longitude, latitude]] = wkb(row.wkb as string, false);
      return { id: row.id as string, longitude, latitude, group: row.poi_group as Place["group"],
        confidence: row.confidence as number | null, nameKey: row.name_key as number | null };
    });
    const roads = (await select(db, `SELECT id, road_class, hex(geometry) AS wkb
      FROM read_parquet(${sqlString(join(root, "transportation.parquet"))}) ORDER BY id`)).map((row): Road => ({
      id: row.id as string, roadClass: row.road_class as string, coordinates: wkb(row.wkb as string, true),
    }));
    return { places, roads, receipt };
  } finally {
    close();
  }
}
