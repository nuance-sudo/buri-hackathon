import * as maplibre from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { METHOD_LABELS, VERIFICATION_LABELS, collectionBounds, previewHeight, renderCollection } from "./model";
import type { BuildingCollection, BuildingFeature, DataSource, Manifest } from "./model";

maplibre.setWorkerUrl(workerUrl);

type Dataset = "pulse" | "town" | "district" | "sogawa" | "synthetic";
type Basemap = "gsi-pale" | "offline";
const DATASETS = {
  pulse: { label: "PULSE 観測27地点", directory: "pulse/", classification: "real_building_pilot" },
  town: { label: "総曲輪一〜四丁目", directory: "town/", classification: "real_building_pilot" },
  district: { label: "総曲輪と周辺・調査候補", directory: "district/", classification: "real_building_pilot" },
  sogawa: { label: "総曲輪・実建物パイロット", directory: "sogawa/", classification: "real_building_pilot" },
  synthetic: { label: "合成3棟・環境確認", directory: "", classification: "synthetic_fixture" },
} as const;
const query = new URLSearchParams(location.search);
let dataset: Dataset = query.get("dataset") === "synthetic" ? "synthetic" : query.get("dataset") === "sogawa" ? "sogawa" : query.get("dataset") === "district" ? "district" : query.get("dataset") === "town" ? "town" : "pulse";
let realBasemap: Basemap = location.protocol === "file:" || query.get("basemap") === "offline" ? "offline" : "gsi-pale";
let basemap: Basemap = dataset === "synthetic" ? "offline" : realBasemap;
let data: BuildingCollection | undefined;
let manifest: Manifest | undefined;
let map: maplibre.Map | undefined;
let mapReady = false;
let selectedId = "";
let zone = "";
let pitch = 52;
let requestId = 0;
let abortLoad: AbortController | undefined;
const duration = window.matchMedia("(prefers-reduced-motion: reduce)").matches ? 0 : 450;

document.querySelector<HTMLDivElement>("#app")!.innerHTML = `
  <header class="masthead">
    <a class="brand" href="./" aria-label="TOYAMA 3D LAB ホーム"><span class="brand-mark" aria-hidden="true">▰</span><span>TOYAMA <strong>3D LAB</strong></span></a>
    <span class="phase">建物データ制作室 <span class="phase-dot">/</span> 04</span>
  </header>
  <main>
    <section class="intro" aria-labelledby="page-title">
      <div><p class="eyebrow">BUILDING HEIGHT WORKSPACE</p><h1 id="page-title">総曲輪の街並みを、根拠とともに。</h1><p id="intro-copy" class="intro-copy">建物を選び、高さの出典と輪郭の対応、現地で確かめたいことを確認します。</p></div>
      <div id="dataset-notice" class="fixture-notice"><span id="dataset-badge" class="fixture-badge">実建物パイロット</span><p id="dataset-description">総曲輪のデータを読み込み中です。</p></div>
    </section>
    <section class="dataset-bar" aria-label="表示するデータと背景">
      <label class="dataset-control" for="dataset-select"><span>データ</span><select id="dataset-select"><option value="pulse">PULSE 観測27地点</option><option value="town">総曲輪一〜四丁目</option><option value="district">総曲輪と周辺・調査候補</option><option value="sogawa">総曲輪・実建物パイロット</option><option value="synthetic">合成3棟・環境確認</option></select></label>
      <label class="dataset-control" for="basemap-select"><span>背景</span><select id="basemap-select"><option value="gsi-pale">地理院タイル・淡色地図</option><option value="offline">背景なし・ローカルグリッド</option></select></label>
      <label class="dataset-control">階数換算<select id="estimate"><option value="0">オフ</option><option value="3">仮定 3 m / 階</option><option value="3.5">仮定 3.5 m / 階</option><option value="4">仮定 4 m / 階</option></select></label>
      <p id="dataset-summary" class="dataset-summary" role="status">読み込み中</p>
    </section>
    <nav id="zones" aria-label="エリアごとに表示" hidden></nav>
    <p id="error-message" class="error-message" role="alert" hidden></p>
    <section class="workspace" aria-label="建物の確認">
      <div class="map-panel">
        <div class="map-toolbar"><span class="panel-label">3D PREVIEW</span><div class="view-actions" role="group" aria-label="地図の視点"><button id="view-3d" class="view-button" aria-pressed="true" disabled>斜め 3D</button><button id="view-2d" class="view-button" aria-pressed="false" disabled>真上 2D</button><button id="view-reset" class="view-button" disabled>全体表示</button></div></div>
        <div class="map-shell"><div id="map" aria-label="建物の3D地図"></div><p id="map-state" class="map-state" role="status">ローカルデータを読み込み中</p><div class="map-caption"><span id="map-caption-label">SOGAWA PILOT</span><p>建物を選んで高さと出典を確認</p></div></div>
        <div class="map-footer"><div class="legend"><span><i class="swatch supplied"></i><span id="supplied-legend">公式資料の高さ</span></span><span><i class="swatch dataset-value"></i>公開データ値</span><span><i class="swatch estimated"></i>階数換算</span><span><i class="swatch unknown"></i>高さ未確認</span></div><p id="fallback-note">未確認の高さは、表示だけ仮置きします。</p><p id="model-note"></p><p id="background-attribution" hidden>背景：<a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer">地理院タイル（淡色地図）</a></p><div id="dataset-attribution" class="dataset-attribution"></div></div>
      </div>
      <aside class="inspector" aria-label="建物一覧と詳細">
        <div class="inspector-heading"><div><p class="eyebrow">BUILDINGS</p><h2>建物一覧</h2></div><span id="building-count" class="count">—</span></div>
        <div class="search-tools">
          <input id="search" type="search" aria-label="建物名またはID" placeholder="建物名・ID で検索">
          <select id="missing" aria-label="高さの状態"><option value="all">すべて</option><option value="missing">高さ未収録</option><option value="field">換算も不可</option></select>
        </div>
        <div id="building-list" class="building-list" aria-label="建物を選択"></div>
        <section class="detail" aria-labelledby="selected-name"><div class="detail-heading"><p id="selected-id" class="eyebrow">選択した建物</p><h2 id="selected-name">読み込み中</h2></div><dl id="building-details"></dl><p id="building-note" class="detail-note"></p></section>
      </aside>
    </section>
    <section class="handoff" aria-labelledby="handoff-title"><div><p class="eyebrow">DATA & FIELD NOTES</p><h2 id="handoff-title">未確認の箇所を、現地へ持ち出す。</h2><p id="handoff-description">建物ID付きの調査票に、写真・階数・撮影方向を記録できます。</p></div><div class="downloads"><a id="download-geojson" class="download primary" aria-disabled="true">GeoJSON を保存 <span aria-hidden="true">↓</span></a><a id="download-survey" class="download" aria-disabled="true">調査票 CSV <span aria-hidden="true">↓</span></a><a id="download-manifest" class="manifest-link" aria-disabled="true">出典マニフェスト</a></div></section>
    <p id="workspace-note" class="workspace-note"></p>
    <details class="source-register"><summary>出典資料と利用条件</summary><p id="dataset-record-description"></p><p id="dataset-dates"></p><ul id="source-register-list"></ul></details>
  </main>
  <footer class="site-footer"><span>TOYAMA PULSE / 3D LAB</span><span>高さの欠損と、表示用の仮置きを分けて記録</span></footer>
`;

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const datasetSelect = element<HTMLSelectElement>("dataset-select");
const basemapSelect = element<HTMLSelectElement>("basemap-select");
datasetSelect.value = dataset;
basemapSelect.value = basemap;
basemapSelect.disabled = dataset === "synthetic";

const estimate = element<HTMLSelectElement>("estimate");
const search = element<HTMLInputElement>("search");
const missingOnly = element<HTMLSelectElement>("missing");
function floorScale() { return dataset === "synthetic" ? 0 : Number(estimate.value); }
function viewOf(f: BuildingFeature) {
  return previewHeight(f.properties, manifest!.rendering.fallback_height_m, floorScale());
}

function dataPath(file: string, selectedDataset = dataset) {
  const embedded = document.getElementById("asset-" + DATASETS[selectedDataset].directory + file);
  if (embedded) return embedded.dataset.url ??= URL.createObjectURL(new Blob([embedded.textContent!], {
    type: file.endsWith(".csv") ? "text/csv;charset=utf-8" : "application/json"
  }));
  return `${import.meta.env.BASE_URL}data/${DATASETS[selectedDataset].directory}${file}`;
}

async function readJson<T>(file: string, selectedDataset: Dataset, signal: AbortSignal): Promise<T> {
  const response = await fetch(dataPath(file, selectedDataset), { signal });
  if (!response.ok) throw new Error(`${file} を読み込めませんでした（${response.status}）。`);
  if (response.headers.get("content-type")?.includes("text/html")) throw new Error(`${file} がデータとして配信されていません。`);
  return response.json() as Promise<T>;
}

function reportError(message: string) {
  const error = element("error-message");
  error.textContent = message;
  error.hidden = false;
}

function clearError() {
  element("error-message").hidden = true;
  element("error-message").textContent = "";
}

function safeLink(label: string, url?: string | null): HTMLElement {
  try {
    const parsed = new URL(url ?? "");
    if (parsed.protocol !== "https:" && parsed.protocol !== "http:") throw new Error("Unsupported protocol");
    const link = document.createElement("a");
    link.textContent = label;
    link.href = parsed.href;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    return link;
  } catch {
    const span = document.createElement("span");
    span.textContent = label;
    return span;
  }
}

function sources(): DataSource[] {
  if (!manifest) return [];
  const entries = [...(manifest.sources ?? []), ...(manifest.source ? [manifest.source] : [])];
  return entries.filter((entry, index) => entries.findIndex((candidate) => candidate.id === entry.id) === index);
}

function sourceNode(id?: string | null, url?: string | null): HTMLElement {
  const source = sources().find((entry) => entry.id === id);
  return safeLink(source?.title ?? id ?? "出典未登録", url ?? source?.source_url);
}

function bounds() {
  return manifest?.bounds ?? collectionBounds(data!);
}

function grid() {
  const [west, south, east, north] = bounds();
  const center = [(west + east) / 2, (south + north) / 2];
  const width = Math.max(east - west, 0.0012) * 2;
  const height = Math.max(north - south, 0.0009) * 2;
  const features = [];
  for (let step = -10; step <= 10; step += 1) {
    const longitude = center[0] + step * width / 10;
    const latitude = center[1] + step * height / 10;
    features.push(
      { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [[longitude, center[1] - height], [longitude, center[1] + height]] } },
      { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [[center[0] - width, latitude], [center[0] + width, latitude]] } },
    );
  }
  return { type: "FeatureCollection" as const, features };
}

function mapStyle(): maplibre.StyleSpecification {
  const style: maplibre.StyleSpecification = {
    version: 8,
    sources: { buildings: { type: "geojson", data: renderCollection(data!, manifest!.rendering.fallback_height_m, floorScale()) } },
    layers: [{ id: "background", type: "background", paint: { "background-color": "#111e24" } }],
  };
  if (basemap === "gsi-pale" && dataset !== "synthetic") {
    style.sources.gsi = {
      type: "raster", tileSize: 256, minzoom: 9, maxzoom: 18,
      tiles: ["https://cyberjapandata.gsi.go.jp/xyz/pale/{z}/{x}/{y}.png"],
      attribution: '<a href="https://maps.gsi.go.jp/development/ichiran.html">地理院タイル</a>',
    };
    style.layers.push({ id: "gsi-pale", type: "raster", source: "gsi" });
  } else {
    style.sources.grid = { type: "geojson", data: grid() };
    style.layers.push({ id: "grid", type: "line", source: "grid", paint: { "line-color": "#2c424b", "line-width": 1, "line-opacity": 0.55 } });
  }
  if (manifest?.zones && manifest.streets) {
    style.sources.zones = {type:"geojson",data:manifest.zones};
    style.sources.streets = {type:"geojson",data:manifest.streets};
    if (basemap === "offline") style.layers.push({
      id:"streets", type:"line",source:"streets",paint:{
        "line-color":"#50666c","line-width":["interpolate",["linear"],["zoom"],14,1,18,10],
        "line-opacity":0.72,
      },
    });
    style.layers.push({id:"boundaries", type:"line",source:"zones",paint:{
      "line-color":basemap==="offline"?"#7bded2":"#136565","line-dasharray":[3,3],"line-width":1.6,
    }});
  }
  style.layers.push(
    { id: "footprints", type: "fill", source: "buildings", paint: { "fill-color": "#84b8ac", "fill-opacity": 0.2 } },
    { id: "buildings", type: "fill-extrusion", source: "buildings", paint: {
      "fill-extrusion-color": ["match", ["get", "render_method"], "fixture_value", "#8cb9ac", "official_document", "#6b9e8e", "open_dataset", "#8899bb", "floors_estimate", "#779bab", "#cba56d"],
      "fill-extrusion-height": ["get", "render_height_m"],
      "fill-extrusion-base": 0,
      "fill-extrusion-opacity": 0.95,
    } },
    { id: "selection", type: "line", source: "buildings", filter: ["==", ["get", "building_id"], selectedId], paint: { "line-color": basemap === "gsi-pale" ? "#c5452f" : "#f4ead4", "line-width": 3 } },
  );
  if (manifest?.sites) {
    style.sources.sites = {type:"geojson",data:manifest.sites};
    style.layers.push({id:"sites",type:"circle",source:"sites",paint:{
      "circle-radius":6,"circle-color":"#ff5169","circle-stroke-color":"#fff","circle-stroke-width":1.6,
      "circle-pitch-alignment":"viewport",
    }});
  }
  return style;
}

function syncViewButtons() {
  element("view-3d").setAttribute("aria-pressed", String(pitch !== 0));
  element("view-2d").setAttribute("aria-pressed", String(pitch === 0));
}

function fitDataset(animate = false) {
  if (!map || !data) return;
  const [west, south, east, north] = zone ? collectionBounds({type:"FeatureCollection",features:data.features.filter(f=>f.properties.zone===zone)}) : bounds();
  map.fitBounds([[west, south], [east, north]], {
    padding: { top: 80, bottom: 65, left: 38, right: 38 },
    maxZoom: dataset === "synthetic" ? 18.6 : 17.8,
    pitch, bearing: -22, duration: animate ? duration : 0,
  });
}

function selectBuilding(feature: BuildingFeature) {
  const property = feature.properties;
  selectedId = property.building_id;
  for (const button of element("building-list").querySelectorAll<HTMLButtonElement>("button")) {
    button.setAttribute("aria-pressed", String(button.dataset.buildingId === selectedId));
  }
  element("selected-id").textContent = property.building_id;
  element("selected-name").textContent = property.name;
  const rows: Array<[string, string | HTMLElement]> = [
    ["高さ · height_m", property.height_m === null ? "未確認（null）" : `${property.height_is_approximate ? "約 " : ""}${property.height_m} m`],
    ["取得・算出方法", METHOD_LABELS[property.method]],
    ["高さの基準", property.height_reference ?? "未確認"],
    ["高さの出典", property.height_m === null ? "未取得（輪郭の出典とは別）" : sourceNode(property.height_source_id ?? property.source, property.source_url)],
    ["確認状態", VERIFICATION_LABELS[property.verification_status]],
    ["輪郭の出典", sourceNode(property.footprint_source_id ?? (property.data_classification === "synthetic_fixture" || property.height_m === null ? property.source : undefined), property.footprint_source_url)],
    ["輪郭の元 ID", property.source_feature_id],
  ];
  if (property.zone) rows.unshift([dataset==="pulse"?"表示エリア":"町丁目（推定）",property.zone]);
  if (property.address) rows.unshift([property.address_is_area_only ? "所在地（地区単位）" : "所在地", property.address]);
  if (property.num_floors !== null) {
    const synthetic = property.data_classification === "synthetic_fixture";
    const heightIndex = rows.findIndex(([label]) => label === "高さ · height_m");
    rows.splice(heightIndex + 1, 0,
      ["地上階数", `${property.num_floors}階${property.method === "floors_estimate" && property.floor_height_m !== null ? ` × ${property.floor_height_m}m / 階` : ""}`],
      ["階数の出典", property.floors_source_id ? sourceNode(property.floors_source_id) : synthetic ? "合成fixtureの設定値" : "階数の出典未登録"],
      ["階数の取得方法", property.floors_method ? METHOD_LABELS[property.floors_method] : synthetic ? "合成の設定値" : "未記録"],
    );
  }
  for (const id of property.review_source_ids ?? []) rows.push(["照合資料", sourceNode(id)]);
  if (property.footprint_match_status) rows.push(["輪郭の照合", property.footprint_match_status]);
  if (property.footprint_match_note) rows.push(["照合の根拠・課題", property.footprint_match_note]);
  if (property.height_m === null) {
    const view = viewOf(feature);
    rows.unshift(view.render_method === "floors_estimate"
      ? ["表示用の推定", `${property.num_floors} 階 × ${floorScale()} m = ${view.render_height_m} m（未実測）`]
      : ["表示用の仮置き", `${view.render_height_m} m${property.estimate_blocked ? "（棟対応を要確認）" : ""}`]);
  }
  if (dataset !== "synthetic") {
    const [w,s,e,n] = collectionBounds({type:"FeatureCollection", features:[feature]});
    const lat = (s+n)/2, lon = (w+e)/2;
    rows.unshift(["現地調査", safeLink("位置を地図で開く（輪郭の中心）", `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lon}#map=19/${lat}/${lon}`)]);
  }
  element("building-details").replaceChildren(...rows.flatMap(([label, value]) => {
    const term = document.createElement("dt");
    const description = document.createElement("dd");
    term.textContent = label;
    if (typeof value === "string") description.textContent = value;
    else description.append(value);
    return [term, description];
  }));
  element("building-note").textContent = property.notes;
  element("building-note").hidden = !property.notes;
  if (mapReady && map) map.setFilter("selection", ["==", ["get", "building_id"], selectedId]);
}

function setZone(next: string, animate = true) {
  zone = next;
  for (const button of element("zones").querySelectorAll("button")) {
    button.setAttribute("aria-pressed",String(button.dataset.zone===zone));
  }
  filterList();
  if (map && mapReady) {
    for (const layer of ["buildings","footprints","boundaries","sites"]) {
      if (map.getLayer(layer)) map.setFilter(layer,zone ? ["==",["get","zone"],zone] : null);
    }
  }
  if (animate && data) {
    const first = data.features.find(f=>!zone || f.properties.zone===zone);
    if (first) selectBuilding(first);
    fitDataset(true);
  }
}

function zoneControls() {
  const nav = element("zones");
  nav.replaceChildren();
  nav.hidden = dataset !== "town" && dataset !== "pulse";
  if (nav.hidden) return;
  const counts = new Map<string,number>();
  for (const f of data!.features) {
    const key = f.properties.zone!;
    counts.set(key,(counts.get(key) ?? 0)+1);
  }
  const names = dataset==="pulse" ? ["環水公園・駅北","富山駅周辺","県庁・城址公園","総曲輪・中央通り"] :
    ["総曲輪一丁目","総曲輪二丁目","総曲輪三丁目","総曲輪四丁目"];
  for (const name of ["", ...names]) {
    const button = document.createElement("button");
    button.dataset.zone = name;
    button.textContent = ((dataset==="pulse"?name:name.replace("総曲輪","")) || "全域")+"  "+(counts.get(name) ?? data!.features.length);
    button.setAttribute("aria-pressed",String(!name));
    button.onclick = () => { search.value = ""; missingOnly.value = "all"; setZone(name); };
    nav.append(button);
  }
}

let limit = 100;
function filterList() {
  limit = 100;
  renderRows();
}
search.addEventListener("input", filterList);
missingOnly.addEventListener("change", filterList);

function renderRows() {
  const term = search.value.trim().normalize("NFKC").toLowerCase().replace(/\s/g, "");
  const list = element("building-list");
  list.replaceChildren();
  let count = 0;
  for (const feature of data?.features ?? []) {
    const property = feature.properties;
    if (zone && property.zone!==zone) continue;
    if (term && !((property.zone??"")+property.name+property.building_id).normalize("NFKC").toLowerCase().replace(/\s/g,"").includes(term)) continue;
    if (missingOnly.value!=="all" && property.height_m!==null) continue;
    if (missingOnly.value==="field" && property.num_floors && !property.estimate_blocked && dataset!=="synthetic") continue;
    if (++count>limit) continue;
    const button = document.createElement("button");
    button.type = "button";
    const view = viewOf(feature);
    const predicted = view.render_method === "floors_estimate" && property.height_m === null;
    button.className = `building-row ${view.render_method}`;
    button.setAttribute("aria-pressed",String(property.building_id===selectedId));
    button.dataset.buildingId = property.building_id;
    button.setAttribute("aria-pressed", "false");
    const dot = document.createElement("span");
    dot.className = "building-dot";
    dot.setAttribute("aria-hidden", "true");
    const label = document.createElement("span");
    label.className = "building-label";
    const name = document.createElement("strong");
    name.textContent = property.name;
    const method = document.createElement("small");
    method.textContent = predicted ? "階数換算・未確認" : METHOD_LABELS[property.method];
    if (property.zone) method.textContent = property.zone.replace(/^総曲輪(?=.[丁])/,"")+" · "+method.textContent;
    label.append(name, method);
    const height = document.createElement("span");
    height.className = "building-height";
    height.textContent = predicted ? `推定 ${view.render_height_m} m` : property.height_m === null ? "未確認" : `${property.height_is_approximate ? "約 " : ""}${property.height_m} m`;
    button.append(dot, label, height);
    button.addEventListener("click", () => {
      selectBuilding(feature);
      const [w,s,e,n] = collectionBounds({type:"FeatureCollection", features:[feature]});
      map?.easeTo({center:[(w+e)/2,(s+n)/2],zoom:Math.max(17.3,map.getZoom()),duration});
    });
    list.append(button);
  }
  element("building-count").textContent = `一覧 ${count} / ${data?.features.length ?? 0} 件`;
  if (count>limit) {
    const more=document.createElement("button");
    more.textContent="さらに表示（残り "+(count-limit)+"件）";
    more.onclick=()=>{limit+=100;renderRows();};
    list.append(more);
  }
}
function populateBuildings(reset = true) {
  if (reset) { search.value = ""; missingOnly.value = "all"; }
  filterList();
  selectBuilding((!reset && data!.features.find(f => f.properties.building_id === selectedId)) || data!.features[0]);
}

function displayDate(value: string) {
  if (!value.includes("T")) return value;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return `${new Intl.DateTimeFormat("ja-JP", {
    timeZone: "Asia/Tokyo", year: "numeric", month: "2-digit", day: "2-digit",
    hour: "2-digit", minute: "2-digit", hour12: false,
  }).format(date)}（JST）`;
}

function populateSources() {
  element("dataset-record-description").textContent = [manifest!.title, manifest!.description].filter(Boolean).join(" — ");
  element("dataset-dates").textContent = [
    manifest!.osm_base_timestamp && `輪郭データ基準日：${displayDate(manifest!.osm_base_timestamp)}`,
    manifest!.source_published_at && `資料公開日：${displayDate(manifest!.source_published_at)}`,
    manifest!.accessed_at && `取得・確認日：${displayDate(manifest!.accessed_at)}`,
  ].filter(Boolean).join(" / ");
  const creditSources = sources().filter((source, index, all) => source.attribution && all.findIndex((candidate) => candidate.attribution === source.attribution) === index);
  element("dataset-attribution").replaceChildren(...creditSources.flatMap((source, index) => [
    ...(index ? [document.createTextNode(" / ")] : []),
    safeLink(source.attribution!, source.copyright_url ?? source.license_url ?? source.source_url),
  ]));
  element("source-register-list").replaceChildren(...sources().map((source) => {
    const item = document.createElement("li");
    item.append(safeLink(source.title, source.source_url));
    const detail = document.createElement("p");
    if (source.license) detail.append(safeLink(`利用条件：${source.license}`, source.license_url));
    const dates = [
      source.source_published_at && `資料公開日：${displayDate(source.source_published_at)}`,
      source.source_updated_at && `資料更新日：${displayDate(source.source_updated_at)}`,
      source.accessed_at && `取得・確認：${displayDate(source.accessed_at)}`,
      source.attribution,
    ].filter(Boolean).join(" / ");
    if (dates) detail.append(document.createTextNode(`${source.license ? " / " : ""}${dates}`));
    item.append(detail);
    return item;
  }));
}

function updateDatasetText() {
  const synthetic = dataset === "synthetic";
  const missing = data!.features.filter((feature) => feature.properties.height_m === null).length;
  estimate.disabled = synthetic;
  const estimated = data!.features.filter(f => viewOf(f).render_method === "floors_estimate").length;
  element("page-title").textContent = synthetic ? "建物の高さと、根拠を確かめる。" : "総曲輪の街並みを、根拠とともに。";
  element("intro-copy").textContent = synthetic ? "3棟の合成データで、描画・出典・欠損の扱いを確認する作業環境。" : "建物を選び、高さの出典と輪郭の対応、現地で確かめたいことを確認します。";
  element("dataset-badge").textContent = synthetic ? "合成データ・環境確認用" : "実建物パイロット・整備中";
  element("dataset-notice").classList.toggle("real-notice", !synthetic);
  element("dataset-description").textContent = synthetic ? "この3棟の輪郭・高さは架空です。実在する建物を表していません。" : `${data!.features.length}件の輪郭を表示。OSMの名称・階数は現況と異なる場合があります。`;
  if (dataset === "pulse") {
    element("page-title").textContent = "環水公園から、富山駅、総曲輪へ。";
    element("dataset-badge").textContent = "PULSE 観測27地点";
    element("dataset-description").textContent = "赤丸は人流観測地点の推定位置。4区分は緯度で分けた表示範囲です。OSMの高さは未検証です。";
  }
  if (dataset === "town") {
    element("dataset-badge").textContent = "総曲輪一〜四丁目";
    element("dataset-description").textContent = "2020年国勢調査の町丁目境界で集計。建物の高さが未確認の場所は仮表示です。";
  }
  element("dataset-summary").textContent = `${data!.features.length}件 · 高さ収録 ${data!.features.length - missing} · 未確認 ${missing} · 表示の階数換算 ${estimated}`;
  element("building-count").textContent = `${data!.features.length}件 / 高さ未収録 ${missing}`;
  element("map-caption-label").textContent = synthetic ? "LOCAL FIXTURE" : dataset==="pulse"?"TOYAMA PULSE":"SOGAWA PILOT";
  element("map").setAttribute("aria-label", `${DATASETS[dataset].label} ${data!.features.length}棟の3D地図`);
  element("supplied-legend").textContent = synthetic ? "合成の設定値" : "公式資料の高さ";
  element("fallback-note").textContent = `階数換算は仮定に基づく表示です。換算しない未確認分は${manifest!.rendering.fallback_height_m}m。原本の height_m: null は保持します。`;
  element("model-note").textContent = synthetic ? "建物輪郭・高さともに架空の環境確認用データです。" : "高さを輪郭全体へ押し出す簡略モデルです。最高高さがある建物も、低層部・屋根形状・地形の高低差は再現していません。";
  element("handoff-title").textContent = synthetic ? "確認した内容を、次の作業へ。" : "未確認の箇所を、現地へ持ち出す。";
  element("handoff-description").textContent = synthetic ? "原本のGeoJSONと、建物IDで対応する調査票を手元に保存できます。" : "建物ID付きの調査票に、写真・階数・撮影方向を記録できます。";
  element("workspace-note").textContent = synthetic ? "調査票も入力形式のサンプルです。架空の建物なので、現地調査の対象ではありません。" : "公表値・既存データ値・階数換算・未確認を区別しています。写真や階数の確認だけでは、高さの実測済みとは扱いません。";
  element("background-attribution").hidden = basemap !== "gsi-pale";
  element("map-caption-label").parentElement!.classList.toggle("pale-caption", basemap === "gsi-pale");
  for (const [id, file] of [["download-geojson", "buildings.geojson"], ["download-survey", "survey-template.csv"], ["download-manifest", "manifest.json"]]) {
    const link = element<HTMLAnchorElement>(id);
    link.href = dataPath(file);
    link.download = `toyama-lab-${dataset}-${file}`;
    link.removeAttribute("aria-disabled");
  }
  populateSources();
}

function createMap() {
  mapReady = false;
  const [west, south, east, north] = bounds();
  try {
    map = new maplibre.Map({
      container: "map", center: [(west + east) / 2, (south + north) / 2], zoom: 16.5,
      pitch, bearing: -22, maxPitch: 65, minZoom: 10, maxZoom: 21,
      attributionControl: false, renderWorldCopies: false, fadeDuration: 0,
      canvasContextAttributes: { antialias: true }, style: mapStyle(),
    });
    fitDataset();
    map.addControl(new maplibre.NavigationControl({ showCompass: true }), "top-right");
    map.on("style.load", () => {
      mapReady = true;
      if (dataset==="town" || dataset==="pulse") setZone(zone,false);
      map!.setFilter("selection", ["==", ["get", "building_id"], selectedId]);
      element("map-state").textContent = `${dataset === "synthetic" ? "合成" : dataset==="pulse"?"PULSE ":"総曲輪の実建物"}${data!.features.length}棟を表示中`;
      for (const button of document.querySelectorAll<HTMLButtonElement>(".view-button")) button.disabled = false;
    });
    if (dataset==="pulse") map.on("click","sites",event=>{
      const p=event.features?.[0]?.properties;
      if (p && map) new maplibre.Popup().setLngLat(event.lngLat).setText(p.id+" "+p.name+"（推定位置）").addTo(map);
    });
    map.on("click", "buildings", (event) => {
      if (map?.getLayer("sites") && map.queryRenderedFeatures(event.point,{layers:["sites"]}).length) return;
      const id = event.features?.[0]?.properties.building_id;
      const feature = data?.features.find((item) => item.properties.building_id === id);
      if (feature) selectBuilding(feature);
    });
    map.on("mouseenter", "buildings", () => { map!.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "buildings", () => { map!.getCanvas().style.cursor = ""; });
    map.on("pitchend", () => { pitch = map!.getPitch(); syncViewButtons(); });
    map.on("error", (event) => {
      if ("sourceId" in event && event.sourceId === "gsi") {
        reportError("淡色地図を取得できませんでした。「背景なし・ローカルグリッド」へ切り替えると、建物データを引き続き確認できます。");
      } else {
        reportError(`地図の表示を確認してください。${event.error.message}`);
      }
    });
  } catch (error) {
    element("map-state").textContent = "3D表示を開始できませんでした";
    reportError(`ブラウザのWebGL環境を確認してください。建物一覧とダウンロードは利用できます。${error instanceof Error ? error.message : String(error)}`);
  }
}

function updateUrl() {
  const url = new URL(location.href);
  url.searchParams.set("dataset", dataset);
  url.searchParams.set("basemap", basemap);
  if (location.protocol !== "file:") history.replaceState(null, "", url);
}

async function loadDataset(nextDataset: Dataset) {
  const currentRequest = ++requestId;
  abortLoad?.abort();
  const controller = new AbortController();
  abortLoad = controller;
  clearError();
  element("map-state").textContent = `${DATASETS[nextDataset].label}を読み込み中`;
  element("dataset-summary").textContent = "読み込み中";
  try {
    const [nextData, nextManifest] = await Promise.all([
      readJson<BuildingCollection>("buildings.geojson", nextDataset, controller.signal),
      readJson<Manifest>("manifest.json", nextDataset, controller.signal),
    ]);
    if (currentRequest !== requestId) return;
    if (nextManifest.data_classification !== DATASETS[nextDataset].classification || nextData.type !== "FeatureCollection" || nextData.features.length === 0) {
      throw new Error("データ区分または建物一覧が想定と一致しません。");
    }
    if (map) pitch = map.getPitch();
    mapReady = false;
    map?.remove();
    map = undefined;
    dataset = nextDataset;
    zone = "";
    data = nextData;
    manifest = nextManifest;
    basemap = dataset === "synthetic" ? "offline" : realBasemap;
    basemapSelect.value = basemap;
    basemapSelect.disabled = dataset === "synthetic";
    for (const button of document.querySelectorAll<HTMLButtonElement>(".view-button")) button.disabled = true;
    updateDatasetText();
    populateBuildings();
    zoneControls();
    syncViewButtons();
    createMap();
    updateUrl();
  } catch (error) {
    if (currentRequest !== requestId || controller.signal.aborted) return;
    element("map-state").textContent = "データを読み込めませんでした";
    element("dataset-summary").textContent = "読み込みエラー";
    reportError(`${DATASETS[nextDataset].label}を開けませんでした。${error instanceof Error ? error.message : String(error)} データ選択から合成3棟の環境確認も利用できます。`);
    datasetSelect.value = dataset;
    if (!data) element("selected-name").textContent = "読み込みエラー";
  }
}

estimate.addEventListener("change", () => {
  if (!data || !manifest) return;
  updateDatasetText();
  populateBuildings(false);
  mapReady = false;
  map?.setStyle(mapStyle(), { diff: false });
});
datasetSelect.addEventListener("change", () => { void loadDataset(datasetSelect.value as Dataset); });
basemapSelect.addEventListener("change", () => {
  if (!data || !manifest || dataset === "synthetic") return;
  clearError();
  realBasemap = basemapSelect.value as Basemap;
  basemap = realBasemap;
  mapReady = false;
  map?.setStyle(mapStyle(), { diff: false });
  updateDatasetText();
  updateUrl();
});
element("view-3d").addEventListener("click", () => { pitch = 52; map?.easeTo({ pitch, duration }); syncViewButtons(); });
element("view-2d").addEventListener("click", () => { pitch = 0; map?.easeTo({ pitch, duration }); syncViewButtons(); });
element("view-reset").addEventListener("click", () => zone ? setZone("") : fitDataset(true));
void loadDataset(dataset);
