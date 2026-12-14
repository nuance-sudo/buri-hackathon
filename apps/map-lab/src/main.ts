import * as maplibre from "maplibre-gl";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?worker&url";
import "maplibre-gl/dist/maplibre-gl.css";
import "./style.css";
import { METHOD_LABELS, renderCollection } from "./model";
import type { BuildingCollection, BuildingFeature, Manifest } from "./model";

maplibre.setWorkerUrl(workerUrl);

const app = document.querySelector<HTMLDivElement>("#app")!;
app.innerHTML = `
  <header class="masthead">
    <a class="brand" href="./" aria-label="TOYAMA 3D LAB ホーム"><span class="brand-mark" aria-hidden="true">▰</span><span>TOYAMA <strong>3D LAB</strong></span></a>
    <span class="phase">建物データ制作室 <span class="phase-dot">/</span> 01</span>
  </header>
  <main>
    <section class="intro" aria-labelledby="page-title">
      <div><p class="eyebrow">BUILDING HEIGHT WORKSPACE</p><h1 id="page-title">建物の高さと、根拠を確かめる。</h1><p class="intro-copy">輪郭・高さ・出典を見比べながら、富山の3D地図を育てるための作業環境。</p></div>
      <div class="fixture-notice"><span class="fixture-badge">合成データ・環境確認用</span><p>この3棟の輪郭・高さは架空です。<br>実在する建物を表していません。</p></div>
    </section>
    <section class="workspace" aria-label="建物の確認">
      <div class="map-panel">
        <div class="map-toolbar"><span class="panel-label">3D PREVIEW</span><div class="view-actions" role="group" aria-label="地図の視点"><button id="view-3d" class="view-button" aria-pressed="true">斜め 3D</button><button id="view-2d" class="view-button" aria-pressed="false">真上 2D</button><button id="view-reset" class="view-button">全体表示</button></div></div>
        <div class="map-shell"><div id="map" aria-label="合成建物3棟の3D地図"></div><p id="map-state" class="map-state" role="status">ローカルデータを読み込み中</p><div class="map-caption"><span>LOCAL FIXTURE</span><p>建物を選んで高さと出典を確認</p></div></div>
        <div class="map-footer"><div class="legend"><span><i class="swatch supplied"></i>合成の設定値</span><span><i class="swatch estimated"></i>階数換算</span><span><i class="swatch unknown"></i>高さ未確認</span></div><p id="fallback-note">未確認の高さは、表示だけ仮置きします。</p></div>
      </div>
      <aside class="inspector" aria-label="建物一覧と詳細">
        <div class="inspector-heading"><div><p class="eyebrow">BUILDINGS</p><h2>建物一覧</h2></div><span id="building-count" class="count">—</span></div>
        <div id="building-list" class="building-list" aria-label="建物を選択"></div>
        <section class="detail" aria-labelledby="selected-name"><div class="detail-heading"><p id="selected-id" class="eyebrow">選択した建物</p><h2 id="selected-name">読み込み中</h2></div><dl id="building-details"></dl><p id="building-note" class="detail-note"></p></section>
      </aside>
    </section>
    <section class="handoff" aria-labelledby="handoff-title"><div><p class="eyebrow">DATA & FIELD NOTES</p><h2 id="handoff-title">確認した内容を、次の作業へ。</h2><p>原本のGeoJSONと、建物IDで対応する調査票を手元に保存できます。</p></div><div class="downloads"><a id="download-geojson" class="download primary" download="toyama-lab-synthetic-buildings.geojson">GeoJSON を保存 <span aria-hidden="true">↓</span></a><a id="download-survey" class="download" download="toyama-lab-synthetic-survey.csv">調査票 CSV <span aria-hidden="true">↓</span></a><a id="download-manifest" class="manifest-link" download="toyama-lab-manifest.json">出典マニフェスト</a></div></section>
    <p class="workspace-note">現在は環境確認用の合成データです。調査票も入力形式のサンプルであり、現地で探す建物ではありません。</p>
    <p id="error-message" class="error-message" role="alert" hidden></p>
  </main>
  <footer class="site-footer"><span>TOYAMA PULSE / 3D LAB</span><span>高さの欠損と、表示用の仮置きを分けて記録</span></footer>
`;

function element<T extends HTMLElement>(id: string): T {
  return document.getElementById(id) as T;
}

const dataPath = (file: string) => `${import.meta.env.BASE_URL}data/${file}`;
element<HTMLAnchorElement>("download-geojson").href = dataPath("buildings.geojson");
element<HTMLAnchorElement>("download-survey").href = dataPath("survey-template.csv");
element<HTMLAnchorElement>("download-manifest").href = dataPath("manifest.json");

async function readJson<T>(file: string): Promise<T> {
  const response = await fetch(dataPath(file));
  if (!response.ok) throw new Error(`${file} を読み込めませんでした（${response.status}）。`);
  return response.json() as Promise<T>;
}

function reportError(message: string) {
  const error = element("error-message");
  error.textContent = message;
  error.hidden = false;
}

function grid() {
  const features = [];
  for (let step = -8; step <= 8; step += 1) {
    const longitude = 137.2131 + step * 0.0002;
    const latitude = 36.6952 + step * 0.00016;
    features.push(
      { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [[longitude, 36.69392], [longitude, 36.69648]] } },
      { type: "Feature" as const, properties: {}, geometry: { type: "LineString" as const, coordinates: [[137.2115, latitude], [137.2147, latitude]] } },
    );
  }
  return { type: "FeatureCollection" as const, features };
}

async function start() {
  const [data, manifest] = await Promise.all([readJson<BuildingCollection>("buildings.geojson"), readJson<Manifest>("manifest.json")]);
  if (manifest.data_classification !== "synthetic_fixture" || data.features.length === 0) {
    throw new Error("環境確認用の合成データを確認できませんでした。");
  }
  const fallbackHeight = manifest.rendering.fallback_height_m;
  const missing = data.features.filter((feature) => feature.properties.height_m === null).length;
  element("building-count").textContent = `${data.features.length}棟 / 未確認 ${missing}`;
  element("fallback-note").textContent = `高さ未確認は表示のみ${fallbackHeight}m。原本の height_m: null は保持します。`;
  let map: maplibre.Map | undefined;
  let mapReady = false;
  let selectedId = data.features[0].properties.building_id;
  const list = element("building-list");

  function selectBuilding(feature: BuildingFeature) {
    const property = feature.properties;
    selectedId = property.building_id;
    for (const button of list.querySelectorAll<HTMLButtonElement>("button")) {
      button.setAttribute("aria-pressed", String(button.dataset.buildingId === selectedId));
    }
    element("selected-id").textContent = property.building_id;
    element("selected-name").textContent = property.name;
    const rows: Array<[string, string]> = [
      ["高さ · height_m", property.height_m === null ? "未確認（null）" : `${property.height_m} m`],
      ["方法 · method", `${METHOD_LABELS[property.method]} / ${property.method}`],
      ["出典 · source", property.source],
      ["元データ ID", property.source_feature_id],
      ["確認状態", property.verification_status === "unconfirmed" ? "高さ未確認・合成データ" : "合成データ（実建物の検証前）"],
    ];
    if (property.num_floors !== null) rows.splice(1, 0, ["換算の前提", `${property.num_floors}階 × ${property.floor_height_m}m / 階`]);
    if (property.height_m === null) rows.push(["表示用の仮置き", `${fallbackHeight} m（原本には保存しない）`]);
    element("building-details").replaceChildren(...rows.flatMap(([label, value]) => {
      const term = document.createElement("dt");
      const description = document.createElement("dd");
      term.textContent = label;
      description.textContent = value;
      return [term, description];
    }));
    element("building-note").textContent = property.notes;
    if (mapReady && map) {
      map.setFilter("selection", ["==", ["get", "building_id"], selectedId]);
    }
  }

  for (const feature of data.features) {
    const property = feature.properties;
    const button = document.createElement("button");
    button.type = "button";
    button.className = `building-row ${property.method}`;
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
    method.textContent = METHOD_LABELS[property.method];
    label.append(name, method);
    const height = document.createElement("span");
    height.className = "building-height";
    height.textContent = property.height_m === null ? "未確認" : `${property.height_m} m`;
    button.append(dot, label, height);
    button.addEventListener("click", () => selectBuilding(feature));
    list.append(button);
  }
  selectBuilding(data.features[0]);

  const initialCamera = { center: [137.21312, 36.6952] as [number, number], zoom: 18.25, pitch: 52, bearing: -22 };
  try {
    map = new maplibre.Map({
      container: "map",
      ...initialCamera,
      maxPitch: 65,
      minZoom: 15,
      maxZoom: 21,
      attributionControl: false,
      renderWorldCopies: false,
      fadeDuration: 0,
      canvasContextAttributes: { antialias: true },
      style: {
        version: 8,
        sources: {
          buildings: { type: "geojson", data: renderCollection(data, fallbackHeight) },
          grid: { type: "geojson", data: grid() },
        },
        layers: [
          { id: "background", type: "background", paint: { "background-color": "#111e24" } },
          { id: "grid", type: "line", source: "grid", paint: { "line-color": "#2c424b", "line-width": 1, "line-opacity": 0.55 } },
          { id: "footprints", type: "fill", source: "buildings", paint: { "fill-color": "#84b8ac", "fill-opacity": 0.2 } },
          { id: "buildings", type: "fill-extrusion", source: "buildings", paint: {
            "fill-extrusion-color": ["match", ["get", "method"], "fixture_value", "#8cb9ac", "floors_estimate", "#779bab", "#cba56d"],
            "fill-extrusion-height": ["get", "render_height_m"],
            "fill-extrusion-base": 0,
            "fill-extrusion-opacity": 0.95,
          } },
          { id: "selection", type: "line", source: "buildings", filter: ["==", ["get", "building_id"], selectedId], paint: { "line-color": "#f4ead4", "line-width": 3 } },
        ],
      },
    });
    map.addControl(new maplibre.NavigationControl({ showCompass: true }), "top-right");
    map.on("load", () => {
      mapReady = true;
      map!.setFilter("selection", ["==", ["get", "building_id"], selectedId]);
      element("map-state").textContent = `ローカルの合成${data.features.length}棟を表示中`;
    });
    map.on("click", "buildings", (event) => {
      const id = event.features?.[0]?.properties.building_id;
      const feature = data.features.find((item) => item.properties.building_id === id);
      if (feature) selectBuilding(feature);
    });
    map.on("mouseenter", "buildings", () => { map!.getCanvas().style.cursor = "pointer"; });
    map.on("mouseleave", "buildings", () => { map!.getCanvas().style.cursor = ""; });
    map.on("error", (event) => {
      element("map-state").textContent = "地図表示でエラーが発生しました";
      reportError(`地図の表示を確認してください。${event.error.message}`);
    });
    const setView = (pitch: number) => {
      map!.easeTo({ pitch, duration: 450 });
      element("view-3d").setAttribute("aria-pressed", String(pitch !== 0));
      element("view-2d").setAttribute("aria-pressed", String(pitch === 0));
    };
    element("view-3d").addEventListener("click", () => setView(initialCamera.pitch));
    element("view-2d").addEventListener("click", () => setView(0));
    element("view-reset").addEventListener("click", () => {
      map!.easeTo({ ...initialCamera, duration: 450 });
      element("view-3d").setAttribute("aria-pressed", "true");
      element("view-2d").setAttribute("aria-pressed", "false");
    });
  } catch (error) {
    element("map-state").textContent = "3D表示を開始できませんでした";
    reportError(`ブラウザのWebGL環境を確認してください。建物一覧とダウンロードは利用できます。${error instanceof Error ? error.message : String(error)}`);
    for (const button of document.querySelectorAll<HTMLButtonElement>(".view-button")) button.disabled = true;
  }
}

start().catch((error: unknown) => {
  element("map-state").textContent = "データを読み込めませんでした";
  element("selected-name").textContent = "読み込みエラー";
  reportError(error instanceof Error ? error.message : String(error));
});
