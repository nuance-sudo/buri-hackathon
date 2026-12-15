import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";

// Node.js 24 runs this TypeScript directly. No network or GIS service is used.
type Source = { id: string; title: string; source_url: string; [key: string]: unknown };
type Height = { value_m: number; source_id: string; reference: string; is_approximate: boolean };
type Building = {
  building_id: string;
  osm_way_id: number;
  name: string;
  address: string;
  address_is_area_only: boolean;
  height: Height | null;
  floors: { value: number; source_id: string; method: "official_document" | "open_dataset" } | null;
  underground_floors: number | null;
  penthouse_floors: number | null;
  verification_status: "source_verified" | "needs_review" | "unconfirmed";
  footprint_match_status: string;
  footprint_match_note: string;
  identity_source_ids: string[];
  height_candidates: Record<string, unknown>[];
  notes: string;
  survey: { priority: "P1" | "P2"; missing_fields: string[]; questions: string; required_view: string };
};
type Way = {
  type: "way"; id: number; version: number; timestamp: string;
  tags: Record<string, string>;
  nodes: number[];
  geometry: { lon: number; lat: number }[];
};

const input = new URL("../../data/map-lab/sogawa/", import.meta.url);
const output = new URL("../../apps/map-lab/public/data/sogawa/", import.meta.url);
const args = process.argv.slice(2);
assert.ok(args.length === 1 && ["--write", "--check"].includes(args[0]), "Use --write or --check");
const [snapshotText, ledgerText, catalogText] = await Promise.all([
  readFile(new URL("osm-buildings.json", input), "utf8"),
  readFile(new URL("height-ledger.json", input), "utf8"),
  readFile(new URL("catalog.json", input), "utf8"),
]);
const snapshot = JSON.parse(snapshotText) as { elements: Way[]; osm3s: { timestamp_osm_base: string } };
const ledger = JSON.parse(ledgerText) as {
  dataset_id: string; version: string; reviewed_at: string;
  buildings: Building[]; deferred: unknown[];
};
const catalog = JSON.parse(catalogText) as {
  sources: Source[];
  acquisition: { retrieved_at: string; [key: string]: unknown };
};
const sourceById = new Map(catalog.sources.map((source) => [source.id, source]));
assert.equal(sourceById.size, catalog.sources.length, "Source IDs must be unique");
const footprintSource = sourceById.get("osm_sogawa_20260601");
assert.ok(footprintSource, "Missing footprint source");
const ways = new Map(snapshot.elements.map((way) => [way.id, way]));
assert.equal(ways.size, snapshot.elements.length);
assert.equal(ways.size, ledger.buildings.length, "Snapshot must contain exactly the selected buildings");
const ids = new Set<string>();
const usedWays = new Set<number>();

function source(id: string): Source {
  const result = sourceById.get(id);
  assert.ok(result, `Unknown source: ${id}`);
  return result;
}

function bounds(ring: number[][]): [number, number, number, number] {
  return [Math.min(...ring.map((p) => p[0])), Math.min(...ring.map((p) => p[1])),
    Math.max(...ring.map((p) => p[0])), Math.max(...ring.map((p) => p[1]))];
}

const features = ledger.buildings.map((building) => {
  assert.ok(!ids.has(building.building_id), `Duplicate ID: ${building.building_id}`);
  ids.add(building.building_id);
  assert.ok(!usedWays.has(building.osm_way_id), "One footprint must not receive two independent heights");
  usedWays.add(building.osm_way_id);
  const way = ways.get(building.osm_way_id);
  assert.ok(way && way.type === "way" && way.tags.building, `Missing building way ${building.osm_way_id}`);
  assert.equal(building.building_id, `osm-way-${way.id}`);
  assert.equal(way.nodes.length, way.geometry.length);
  assert.equal(way.nodes[0], way.nodes.at(-1));
  const ring = way.geometry.map(({ lon, lat }) => [lon, lat]);
  assert.ok(ring.length >= 4);
  assert.deepEqual(ring[0], ring.at(-1));
  for (const [lon, lat] of ring) {
    assert.ok(Number.isFinite(lon) && Number.isFinite(lat));
    assert.ok(lon >= 137.208 && lon <= 137.217 && lat >= 36.686 && lat <= 36.695);
  }
  // RFC 7946 outer-ring orientation. Coordinates themselves are not moved.
  const signedArea = ring.slice(0, -1).reduce((total, p, i) =>
    total + p[0] * ring[i + 1][1] - ring[i + 1][0] * p[1], 0);
  assert.ok(Math.abs(signedArea) > 1e-12, "Degenerate footprint");
  if (signedArea < 0) ring.reverse();
  const heightSource = building.height ? source(building.height.source_id) : null;
  if (building.height) {
    assert.ok(Number.isFinite(building.height.value_m) && building.height.value_m > 0);
    assert.ok(building.height.reference);
  } else {
    assert.equal(building.verification_status, "unconfirmed");
    assert.ok(building.survey.missing_fields.includes("height_m"));
  }
  if (building.floors) {
    source(building.floors.source_id);
    assert.ok(Number.isInteger(building.floors.value) && building.floors.value > 0);
  }
  for (const id of building.identity_source_ids) source(id);
  const box = bounds(ring);
  return {
    type: "Feature", id: building.building_id,
    properties: {
      building_id: building.building_id, name: building.name,
      data_classification: "real_building_pilot", address: building.address,
      address_is_area_only: building.address_is_area_only,
      height_m: building.height?.value_m ?? null,
      height_is_approximate: building.height?.is_approximate ?? false,
      height_reference: building.height?.reference ?? null,
      num_floors: building.floors?.value ?? null,
      underground_floors: building.underground_floors,
      penthouse_floors: building.penthouse_floors,
      floors_source_id: building.floors?.source_id ?? null,
      floors_method: building.floors?.method ?? null,
      floor_height_m: null,
      method: building.height ? "official_document" : "unknown",
      verification_status: building.verification_status,
      source: heightSource?.id ?? footprintSource.id,
      height_source_id: heightSource?.id ?? null,
      source_url: heightSource?.source_url ?? null,
      source_published_at: heightSource?.source_published_at ?? null,
      accessed_at: ledger.reviewed_at,
      footprint_source_id: footprintSource.id,
      source_feature_id: `way/${way.id}`,
      footprint_source_url: `https://www.openstreetmap.org/way/${way.id}`,
      footprint_source_version: way.version,
      footprint_element_updated_at: way.timestamp,
      footprint_match_status: building.footprint_match_status,
      footprint_match_note: building.footprint_match_note,
      identity_source_ids: building.identity_source_ids,
      osm_base_timestamp: snapshot.osm3s.timestamp_osm_base,
      osm_tags: way.tags,
      height_candidates: building.height_candidates,
      longitude: Number(((box[0] + box[2]) / 2).toFixed(7)),
      latitude: Number(((box[1] + box[3]) / 2).toFixed(7)),
      reference_point_method: "footprint_bbox_center_not_entrance",
      notes: building.notes,
    },
    geometry: { type: "Polygon", coordinates: [ring] },
  };
});
const collection = { type: "FeatureCollection", features };
const allPoints = features.flatMap((feature) => feature.geometry.coordinates[0]);
const knownHeight = features.filter((feature) => feature.properties.height_m !== null).length;
const manifest = {
  dataset_id: ledger.dataset_id,
  title: "総曲輪・西町・大手町の建物10棟",
  description: "OSMの輪郭に一次資料の高さ・階数を対応付けた制作パイロット。測量成果や完成した3D都市モデルではありません。",
  version: ledger.version,
  data_classification: "real_building_pilot",
  coordinate_reference_system: "EPSG:4326",
  geometry_file: "buildings.geojson", survey_file: "survey-template.csv", height_ledger_file: "height-ledger.json",
  feature_count: features.length, bounds: bounds(allPoints),
  reviewed_at: ledger.reviewed_at,
  osm_base_timestamp: snapshot.osm3s.timestamp_osm_base,
  accessed_at: catalog.acquisition.retrieved_at,
  source: footprintSource, sources: catalog.sources,
  license: "ODbL-1.0", license_url: "https://opendatacommons.org/licenses/odbl/1-0/",
  attribution: "© OpenStreetMap contributors. OSMを抽出・加工し、一次資料の事実情報を追加。",
  acquisition: catalog.acquisition,
  reproducibility: {
    generator: "tools/map-lab/build-sogawa.ts", offline: true,
    snapshot_sha256: createHash("sha256").update(snapshotText).digest("hex"),
    ledger_sha256: createHash("sha256").update(ledgerText).digest("hex"),
    command: "node tools/map-lab/build-sogawa.ts --write",
  },
  metrics: {
    buildings: features.length,
    raw_osm_height_tags: snapshot.elements.filter((way) => way.tags.height).length,
    raw_osm_floor_tags: snapshot.elements.filter((way) => way.tags["building:levels"]).length,
    documented_heights: knownHeight, missing_heights: features.length - knownHeight,
    documented_height_coverage_percent: 100 * knownHeight / features.length,
    official_floor_counts: ledger.buildings.filter((b) => b.floors?.method === "official_document").length,
    field_measured_heights: 0,
    note: "選定した10棟内の充足率。エリア全体の被覆率・高さ精度を表しません。",
  },
  height_methods: {
    official_document: "設計・施工・自治体の一次資料に掲載された高さ。近似値・最高高さの別を保持。",
    open_dataset: "公開データの収録値。一次資料の確認とは別。",
    unknown: "高さは未確認。階数が分かっても自動換算しない。",
  },
  rendering: {
    fallback_height_m: 6, height_property: "render_height_m", fallback_flag_property: "render_height_is_fallback",
    note: "不明高さは画面だけ6m。公表高さも輪郭全体に一律適用する近似で、低層部・塔屋・屋根・地形は未モデル化。",
  },
  limitations: [
    "輪郭データ基準日と取得日は異なります。取得日時点の現況を保証しません。",
    "公式資料の照合であり、現地測量による検証は未実施です。",
    "キラリのOSM階数と公表階数、複合施設の棟・低層部、レガート隣接輪郭は追加確認が必要です。",
    "height-ledger.json の deferred は棟対応未確定のため描画対象外です。",
  ],
};

const header = ["building_id", "name", "longitude", "latitude", "map_url", "priority", "missing_fields",
  "known_height_m", "known_num_floors", "required_view", "questions", "survey_status", "observed_at",
  "photo_ref", "photo_direction_deg", "num_floors", "measured_height_m", "measurement_method", "notes"];
function csv(value: unknown): string {
  const text = value === null || value === undefined ? "" : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}
const surveyRows = features.map((feature, i) => {
  const p = feature.properties;
  const s = ledger.buildings[i].survey;
  return [p.building_id, p.name, p.longitude, p.latitude,
    `https://www.openstreetmap.org/?mlat=${p.latitude}&mlon=${p.longitude}#map=19/${p.latitude}/${p.longitude}`,
    s.priority, s.missing_fields.join(";"), p.height_m, p.num_floors, s.required_view, s.questions,
    "未調査", "", "", "", "", "", "", "位置は輪郭外接矩形の中心。入口・撮影位置ではない。階数観察と高さ実測を分けて記録。"];
});
const json = (value: unknown) => `${JSON.stringify(value, null, 2)}\n`;
const files = new Map([
  ["buildings.geojson", json(collection)], ["manifest.json", json(manifest)],
  ["height-ledger.json", ledgerText],
  ["survey-template.csv", [header, ...surveyRows].map((row) => row.map(csv).join(",")).join("\n") + "\n"],
]);
if (args[0] === "--write") {
  await mkdir(output, { recursive: true });
  for (const [name, content] of files) await writeFile(new URL(name, output), content, "utf8");
} else {
  for (const [name, content] of files) {
    assert.equal(await readFile(new URL(name, output), "utf8"), content, `${name} is stale; regenerate with --write`);
  }
}
console.log(`${args[0] === "--write" ? "Generated" : "Verified reproducibility of"} ${features.length} Sogawa buildings: ${knownHeight} documented heights, ${features.length - knownHeight} null heights.`);

// Wider survey area. Keep unreviewed OSM records separate from the curated ledger.
const districtText = await readFile(new URL("district-ways.json", input), "utf8");
const districtWays: Omit<Way, "nodes" | "type">[] = JSON.parse(districtText);
const reviewText = await readFile(new URL("district-review.json", input), "utf8");
const review = JSON.parse(reviewText) as { sources: Source[]; checks: {
  way:number; osm_floors:number; sources:string[]; height_m?:number; height_source?:string;
  floors?:number; floor_source?:string; candidate_height_m?:number; block_estimate?:boolean;
  reason:string; question:string;
}[] };
for (const item of review.sources) {
  assert.ok(!sourceById.has(item.id));
  sourceById.set(item.id, item);
}
const checks = new Map(review.checks.map(c => [c.way,c]));
assert.equal(checks.size, review.checks.length);
for (const c of checks.values()) {
  assert.ok(districtWays.some(w => w.id === c.way));
  c.sources.forEach(source);
  if (c.height_m) assert.ok(c.height_source && c.sources.includes(c.height_source));
  if (c.floors) assert.ok(c.floor_source && c.sources.includes(c.floor_source));
}
const districtRows = [...surveyRows];
const additions = districtWays.map(way => {
  assert.ok(!usedWays.has(way.id) && way.id !== 198148138, "Duplicate or partial footprint");
  usedWays.add(way.id);
  const ring = way.geometry.map(({lon, lat}) => [lon, lat]);
  assert.ok(ring.length >= 4 && ring.every(([x,y]) => x > 137.2 && x < 137.23 && y > 36.68 && y < 36.70));
  assert.deepEqual(ring[0], ring.at(-1));
  const area = ring.slice(1).reduce((s, [x,y], i) => s + ring[i][0]*y - ring[i][1]*x, 0);
  assert.ok(Math.abs(area) > 1e-12);
  if (area < 0) ring.reverse();
  const [w,s,e,n] = bounds(ring);
  const lon = +((w+e)/2).toFixed(7), lat = +((s+n)/2).toFixed(7);
  const id = `osm-way-${way.id}`;
  const rawLevels = way.tags["building:levels"] ? Number(way.tags["building:levels"]) : null;
  const check = checks.get(way.id);
  if (check) assert.equal(rawLevels, check.osm_floors, "Review OSM update for " + id);
  const levels = check?.floors ?? rawLevels;
  const height = check?.height_m ?? (way.tags.height ? Number(way.tags.height) : null);
  const doc = check?.height_source ? source(check.height_source) : null;
  assert.ok(levels === null || (levels > 0 && Number.isInteger(levels)));
  assert.ok(height === null || (height > 0 && Number.isFinite(height)));
  const url = `https://www.openstreetmap.org/way/${way.id}`;
  const deferred = !!check?.block_estimate || [461733092,461733093].includes(way.id);
  const question = check?.question ?? (deferred ? "低層部と高層部を分け、階数と棟の境界を確認。全体への階数換算は保留。"
    : height ? "収録高さの基準と最高部を資料で照合。" : "建物名と地上階数、塔屋の有無を確認。");
  districtRows.push([id, way.tags.name, lon, lat,
    `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`,
    deferred ? "P1" : "P2", [height === null && "height_m", levels === null && "num_floors", check ? "building_parts" : "identity"].filter(Boolean).join(";"),
    height, levels, "公道から正面と側面。撮影方位を記録。", question, "未調査", "", "", "", "", "", "",
    check?.reason ?? "OSM名称・輪郭は未照合。位置は外接矩形の中心。"]);
  return { type: "Feature", id, geometry: { type: "Polygon", coordinates: [ring] }, properties: {
    building_id:id, name:way.tags.name, data_classification:"real_building_pilot",
    longitude:lon, latitude:lat, source:doc?.id ?? footprintSource.id, source_feature_id:`way/${way.id}`,
    footprint_source_id:footprintSource.id, footprint_source_url:url, footprint_source_version:way.version,
    footprint_element_updated_at:way.timestamp, osm_base_timestamp:snapshot.osm3s.timestamp_osm_base,
    footprint_match_status:check ? "公表資料と比較・範囲要確認" : "OSMのみ・現況未照合", height_m:height,
    height_reference:doc ? "富山市再開発資料の概数（最高部の定義は未確認）" : null,
    height_is_approximate:!!doc, osm_num_floors:rawLevels, review_source_ids:check?.sources,
    candidate_height_m:check?.candidate_height_m,
    height_source_id:doc?.id ?? (height ? footprintSource.id : null), source_url:doc?.source_url ?? (height ? url : null),
    method:doc ? "official_document" : height ? "open_dataset" : "unknown", num_floors:levels, floor_height_m:null,
    floors_source_id:check?.floor_source ?? (levels ? footprintSource.id : null), floors_method:check?.floor_source ? "official_document" : levels ? "open_dataset" : null,
    footprint_match_note:check?.reason ?? "建物名と輪郭の対応はOSM収録時点。現地確認が必要。",
    verification_status:height ? "needs_review" : "unconfirmed", estimate_blocked:deferred, notes:question,
  }};
});
const district = [...features, ...additions];
const missing = district.filter(f => f.properties.height_m === null).length;
const documented = district.filter(f => f.properties.method === "official_document").length;
const districtSource = {...footprintSource, usage_note:"名前付き単純輪郭。県庁の外周と複合ポリゴンは除外。追加分の一部は別資料で照合。"};
const districtManifest = {
  ...manifest, dataset_id:"toyama-sogawa-district-v1", title:"総曲輪と周辺の調査候補",
  description:"当初の10棟と周辺のOSM候補。追加5件を公表資料と比較。地区の全建物を網羅していません。",
  height_ledger_file:"../sogawa/height-ledger.json", feature_count:district.length,
  bounds:bounds(district.flatMap(f=>f.geometry.coordinates[0])),
  source:districtSource, sources:[...catalog.sources,...review.sources].map(x=>x.id===districtSource.id ? districtSource : x),
  acquisition:{...catalog.acquisition, selected_way_count:district.length, selection:districtSource.usage_note},
  reproducibility:{...manifest.reproducibility, district_review_sha256:createHash("sha256").update(reviewText).digest("hex"), district_ways_sha256:createHash("sha256").update(districtText).digest("hex")},
  metrics:{buildings:district.length, documented_heights:documented, missing_heights:missing,
    osm_only_heights:district.length-missing-documented, field_measured_heights:0},
  limitations:[manifest.limitations[0], "公表値の対応保留棟もOSM輪郭として表示。当初の台帳は10棟。追加照合はdistrict-review.jsonを参照。"],
  rendering:{...manifest.rendering,note:"高さ未確認は6mで仮表示。任意の階数換算は表示専用。"},
};
const districtDir = new URL("../district/", output);
if (args[0] === "--write") await mkdir(districtDir, { recursive:true });
for (const [name, content] of [
  ["buildings.geojson", JSON.stringify({...collection, features:district})+"\n"],
  ["manifest.json", json(districtManifest)],
  ["survey-template.csv", [header,...districtRows].map(row=>row.map(csv).join(",")).join("\n")+"\n"],
]) {
  const path = new URL(name,districtDir);
  if (args[0] === "--write") await writeFile(path,content);
  else assert.ok((await readFile(path,"utf8")) === content, "Regenerate district/"+name);
}
console.log(`District: ${district.length} buildings, ${missing} unknown heights`);
