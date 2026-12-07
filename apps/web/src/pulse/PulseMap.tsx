import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibre from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { Location, MeshProfileItem, ParkingFacility } from "../../../../src/contracts/models.js";
import { diffColor, fmt, observationLabel, observationState, rateLabel, shortName, signed, volumeColor } from "./analysis.js";
import { BASEMAPS, mapStyle, photoPaint } from "./basemaps.js";
import type { Basemap } from "./basemaps.js";
import { mapCamera, meshRing, metersRing } from "./geometry.js";
import type { Position } from "./geometry.js";
import { Icon } from "./ui.js";

export type Mode = "pulse" | "heat" | "difference" | "columns";
export type MeshMetric = "populationTotal" | "populationDeltaR3R7" | "socialChangeNet";
export type Sample = { site: Location; value: number | null; change: { delta: number | null; rate: number | null } };

const empty = { type: "FeatureCollection", features: [] } as const;
const collection = (features: object[]) => ({ type: "FeatureCollection", features }) as Parameters<GeoJSONSource["setData"]>[0];
const point = (coordinates: Position, properties: object) => ({
  type: "Feature", geometry: { type: "Point", coordinates }, properties,
});
const polygon = (coordinates: Position[], properties: object) => ({
  type: "Feature", geometry: { type: "Polygon", coordinates: [coordinates] }, properties,
});
const position = (site: { longitude: number; latitude: number }): Position => [site.longitude, site.latitude];

const positive: ExpressionSpecification = ["==", ["get", "status"], "positive"];
const missing: ExpressionSpecification = ["==", ["get", "status"], "missing"];
const zeroOrMissing: ExpressionSpecification = ["!", positive];

const overlays: LayerSpecification[] = [
  { id: "mesh-fill", type: "fill", source: "mesh", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.62 } },
  { id: "mesh-outline", type: "line", source: "mesh", paint: { "line-color": "#52767d", "line-width": 0.65 } },
  { id: "radius-fill", type: "fill", source: "radius", paint: { "fill-color": "#82ecd0", "fill-opacity": 0.10 } },
  { id: "radius-line", type: "line", source: "radius", paint: {
    "line-color": "#94f4d9", "line-width": 2, "line-dasharray": [4, 2],
  } },
  { id: "flow-heat", type: "heatmap", source: "heat", paint: {
    "heatmap-weight": ["get", "weight"], "heatmap-radius": 42, "heatmap-intensity": 1.35, "heatmap-opacity": 0.90,
    "heatmap-color": ["interpolate", ["linear"], ["heatmap-density"], 0, "rgba(0,0,0,0)",
      0.15, "#1b5485", 0.38, "#2fbec5", 0.68, "#f1d78f", 1, "#ff906b"],
  } },
  { id: "flow-columns", type: "fill-extrusion", source: "columns", paint: {
    "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "height"], "fill-extrusion-opacity": 0.92,
  } },
  // Prototype-faithful WebGL 3-layer pulse (glow + animated ring + core)
  { id: "pulse-glow", type: "circle", source: "pulse-sites", filter: ["all", ["==", ["get", "mode"], "pulse"], positive], paint: {
    "circle-radius": ["+", ["get", "ringRadius"], 7],
    "circle-color": ["get", "color"],
    "circle-blur": 0.8,
    "circle-opacity": 0.45,
  } },
  { id: "pulse-ring", type: "circle", source: "pulse-sites", filter: ["all", ["==", ["get", "mode"], "pulse"], positive], paint: {
    "circle-radius": ["get", "ringRadius"],
    "circle-opacity": 0,
    "circle-stroke-color": ["get", "color"],
    "circle-stroke-width": 1.5,
    "circle-stroke-opacity": 0.78,
    "circle-stroke-width-transition": { duration: 0 },
    "circle-stroke-opacity-transition": { duration: 0 },
  } },
  { id: "pulse-core", type: "circle", source: "pulse-sites", filter: ["==", ["get", "mode"], "pulse"], paint: {
    "circle-radius": ["case", positive, ["get", "coreRadius"], 5],
    "circle-color": ["get", "color"],
    "circle-opacity": ["case", missing, 0, 0.98],
    "circle-stroke-width": ["case", positive, 1.2, 2],
    "circle-stroke-color": ["case", missing, "#b4bec6", "#132630"],
  } },
  { id: "heat-sites", type: "circle", source: "pulse-sites", filter: ["==", ["get", "mode"], "heat"], paint: {
    "circle-radius": ["case", positive, 3.2, 5],
    "circle-color": ["case", positive, "#d9f1ee", "#4c81f2"],
    "circle-opacity": ["case", missing, 0, 1],
    "circle-stroke-width": ["case", positive, 1, 2],
    "circle-stroke-color": ["case", missing, "#b4bec6", "#132630"],
  } },
  { id: "diff-sites", type: "circle", source: "pulse-sites", filter: ["==", ["get", "mode"], "difference"], paint: {
    "circle-radius": ["case", ["==", ["get", "diffStatus"], "missing"], 5, ["get", "diffRadius"]],
    "circle-color": ["get", "diffColor"],
    "circle-opacity": ["case", ["==", ["get", "diffStatus"], "missing"], 0, 0.94],
    "circle-stroke-width": 1.6,
    "circle-stroke-color": ["case", ["==", ["get", "diffStatus"], "missing"], "#b4bec6", "#132630"],
  } },
  { id: "columns-ground", type: "circle", source: "pulse-sites", filter: ["all", ["==", ["get", "mode"], "columns"], zeroOrMissing], paint: {
    "circle-radius": 5,
    "circle-color": "#4c81f2",
    "circle-opacity": ["case", missing, 0, 1],
    "circle-stroke-width": 2,
    "circle-stroke-color": ["case", missing, "#b4bec6", "#132630"],
  } },
];

const CLICK_LAYERS = ["pulse-core", "pulse-ring", "diff-sites", "heat-sites", "flow-columns", "columns-ground"];

maplibre.setWorkerUrl(workerUrl);

let protocolRegistered = false;
function registerPmtiles() {
  if (protocolRegistered) return;
  const protocol = new Protocol();
  maplibre.addProtocol("pmtiles", protocol.tile);
  protocolRegistered = true;
}

interface Props {
  sites: readonly Location[];
  samples: readonly Sample[];
  mode: Mode;
  tilted: boolean;
  reduced: boolean;
  maxValue: number;
  basemap: Basemap;
  setBasemap: (value: Basemap) => void;
  primary?: Location;
  comparisonId?: string;
  radius?: 250 | 500;
  mesh?: readonly MeshProfileItem[];
  meshMetric: MeshMetric;
  parking?: readonly ParkingFacility[];
  selectSite: (id: string) => void;
  synthetic: boolean;
}

type MarkerItem = {
  sample: Sample;
  marker: maplibre.Marker;
  button: HTMLButtonElement;
  label: HTMLSpanElement;
  reading: HTMLElement;
};
type Box = { x: number; y: number; w: number; h: number };

function intersects(a: Box, b: Box) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function placeLabels(map: maplibre.Map, items: MarkerItem[]) {
  const { clientWidth, clientHeight } = map.getContainer();
  const reserved: Box[] = [
    { x: 0, y: 0, w: 205, h: 58 }, { x: clientWidth - 55, y: 0, w: 55, h: 106 },
    { x: 0, y: clientHeight - 25, w: clientWidth, h: 25 },
  ];
  const positions = items.map((item) => map.project(position(item.sample.site)));
  for (const { x, y } of positions) reserved.push({ x: x - 8, y: y - 8, w: 16, h: 16 });
  items.forEach(({ button, label }, index) => {
    const { x, y } = positions[index];
    const w = label.offsetWidth + 4;
    const h = label.offsetHeight + 4;
    const distance = Math.max(12, Number(button.dataset.distance) || 14);
    const offsets = [
      [distance, -h / 2],
      [-distance - w, -h / 2],
      [-w / 2, -h - distance],
      [-w / 2, distance],
      [distance, -h - 4],
      [-distance - w, 4],
    ];
    const chosen = offsets.find(([dx, dy]) => {
      const box = { x: x + dx, y: y + dy, w, h };
      return box.x >= 5 && box.y >= 5 && box.x + w <= clientWidth - 5 &&
        box.y + h <= clientHeight - 5 && !reserved.some((other) => intersects(box, other));
    });
    label.dataset.hidden = String(!chosen);
    if (chosen) {
      label.style.translate = `${chosen[0] + 2}px ${chosen[1] + 2}px`;
      reserved.push({ x: x + chosen[0], y: y + chosen[1], w, h });
    }
  });
}

function meshColor(value: number | null, metric: MeshMetric, max: number) {
  if (value === null) return "#5e6575";
  if (metric !== "populationTotal" && value < 0) return `hsl(16 73% ${32 + 33 * Math.sqrt(-value / max)}%)`;
  return `hsl(166 62% ${22 + 47 * Math.sqrt(value / max)}%)`;
}

export function PulseMap(props: Props) {
  const { sites, samples, mode, tilted, reduced, maxValue, basemap, setBasemap, primary,
    comparisonId, radius, mesh, meshMetric, parking, selectSite, synthetic } = props;
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibre.Map>();
  const [ready, setReady] = useState(false);
  const [dim, setDim] = useState(true);
  const [fallback, setFallback] = useState(false);
  const [mapError, setMapError] = useState("");
  const camera = useMemo(() => mapCamera(sites), [sites]);
  const status = useRef({ basemap, selectSite, setBasemap });
  status.current = { basemap, selectSite, setBasemap };

  function fit(target: maplibre.Map) {
    if (!camera.bounds) return;
    target.fitBounds(camera.bounds, {
      padding: Math.min(92, Math.floor(target.getContainer().clientHeight * 0.21)),
      bearing: 0, maxZoom: synthetic ? 16.2 : 16, duration: 0,
    });
  }

  useEffect(() => {
    if (!host.current) return;
    registerPmtiles();
    let instance: maplibre.Map;
    try {
      instance = new maplibre.Map({
        container: host.current, center: camera.center, zoom: 14.5, pitch: 0, maxPitch: 62,
        attributionControl: false, fadeDuration: 0, renderWorldCopies: false,
        canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true, failIfMajorPerformanceCaveat: false },
      });
    } catch {
      setMapError("地図の WebGL 描画を開始できませんでした。");
      return;
    }
    fit(instance);
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(host.current);
    instance.on("error", (event) => {
      const active = status.current;
      if (active.basemap !== "offline-grid" &&
          (("sourceId" in event && event.sourceId === "gsi") || /fetch|tile|pmtiles|network/i.test(event.error.message))) {
        setFallback(true);
        active.setBasemap("offline-grid");
      } else if (active.basemap === "offline-grid") {
        setMapError(event.error.message);
      }
    });
    instance.on("click", (event) => {
      const layers = CLICK_LAYERS.filter((layer) => instance.getLayer(layer));
      if (!layers.length) return;
      const hit = instance.queryRenderedFeatures(event.point, { layers }).find((feature) => feature.properties?.id);
      if (hit) status.current.selectSite(String(hit.properties.id));
    });
    setMap(instance);
    return () => { observer.disconnect(); instance.remove(); };
  }, [camera]);

  useEffect(() => {
    if (!map) return;
    function install() {
      if (!map || map.getSource("mesh")) return;
      for (const name of ["mesh", "radius", "heat", "columns", "pulse-sites"]) {
        map.addSource(name, { type: "geojson", data: { ...empty, features: [] } });
      }
      for (const layer of overlays) map.addLayer(layer);
      map.once("idle", () => setReady(true));
    }
    setReady(false);
    map.on("style.load", install);
    map.setStyle(mapStyle(basemap, camera.center, true), { diff: false });
    return () => { map.off("style.load", install); };
  }, [map, basemap, camera]);

  // Smooth WebGL pulse-ring stroke animation (matches docs/map-prototype.html)
  useEffect(() => {
    if (!map || !ready) return;
    if (reduced || mode !== "pulse") {
      if (map.getLayer("pulse-ring")) {
        map.setPaintProperty("pulse-ring", "circle-stroke-width", 1.5);
        map.setPaintProperty("pulse-ring", "circle-stroke-opacity", 0.78);
      }
      return;
    }
    let frame = 0;
    let last = -Infinity;
    const tick = (now: number) => {
      if (now - last >= 42 && map.getLayer("pulse-ring")) {
        const phase = (now % 2100) / 2100;
        const wave = (1 - Math.cos(phase * 2 * Math.PI)) / 2;
        map.setPaintProperty("pulse-ring", "circle-stroke-width", 1.15 + 3 * wave);
        map.setPaintProperty("pulse-ring", "circle-stroke-opacity", 0.85 - 0.50 * wave);
        last = now;
      }
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [map, ready, reduced, mode]);

  useEffect(() => {
    if (!ready || !map) return;
    if (basemap === "gsi-photo" && map.getLayer("raster")) {
      for (const name of Object.keys(photoPaint) as (keyof typeof photoPaint)[]) {
        map.setPaintProperty("raster", name, dim ? photoPaint[name] : name === "raster-brightness-max" ? 1 : 0);
      }
    }
  }, [map, ready, basemap, dim]);

  useEffect(() => {
    if (map) map.easeTo({ pitch: tilted ? 48 : 0, duration: reduced ? 0 : 350 });
  }, [map, tilted, reduced]);

  useEffect(() => {
    if (!map || !ready) return;
    const sitePoints = samples.map(({ site, value, change }) => {
      const status = observationState(value);
      const ratio = value === null || value <= 0 ? 0 : Math.min(1, value / Math.max(1, maxValue));
      const ringRadius = 6 + ratio * 12;
      const coreRadius = 3.5 + ratio * 4.5;
      const absRatePct = change.rate === null ? 40 : Math.min(120, Math.abs(change.rate) * 100);
      const diffRadius = 5 + (absRatePct / 120) * 7;
      const diffStatus = observationState(change.delta === null ? null : Math.abs(change.delta));
      return point(position(site), {
        id: site.locationId,
        mode,
        status,
        color: volumeColor(value, maxValue),
        ringRadius,
        coreRadius,
        diffStatus,
        diffColor: diffColor(change.delta, change.rate),
        diffRadius,
      });
    });
    (map.getSource("pulse-sites") as GeoJSONSource | undefined)?.setData(collection(sitePoints));

    const positiveFeatures = samples.flatMap(({ site, value }) => {
      if (value === null || value <= 0) return [];
      const ratio = Math.min(1, value / Math.max(1, maxValue));
      return [{ site, color: volumeColor(value, maxValue), weight: Math.sqrt(ratio), ratio }];
    });
    (map.getSource("heat") as GeoJSONSource | undefined)?.setData(collection(mode === "heat"
      ? positiveFeatures.map(({ site, weight }) => point(position(site), { weight })) : []));
    (map.getSource("columns") as GeoJSONSource | undefined)?.setData(collection(mode === "columns"
      ? positiveFeatures.map(({ site, ratio, color }) => polygon(metersRing(position(site), 14, 8), {
        id: site.locationId, color, height: 18 + 185 * ratio,
      })) : []));
  }, [map, ready, samples, mode, maxValue]);

  useEffect(() => {
    if (!map || !ready) return;
    const maximum = Math.max(1, ...(mesh ?? []).map((cell) => Math.abs(cell[meshMetric] ?? 0)));
    const cells = (mesh ?? []).map((cell) => polygon(meshRing(cell.centerLongitude, cell.centerLatitude),
      { color: meshColor(cell[meshMetric], meshMetric, maximum) }));
    (map.getSource("mesh") as GeoJSONSource | undefined)?.setData(collection(cells));
    const range = primary && radius ? [polygon(metersRing(position(primary), radius), {})] : [];
    (map.getSource("radius") as GeoJSONSource | undefined)?.setData(collection(range));
  }, [map, ready, primary, radius, mesh, meshMetric]);

  useEffect(() => {
    if (!map) return;
    const markers = (parking ?? []).map((facility) => {
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "parking-pin";
      pin.textContent = "P";
      pin.setAttribute("aria-label", `市営駐車場 ${facility.name}`);
      const details = document.createElement("div");
      details.textContent = `${facility.name} · 収容 ${fmt(facility.capacity, "台")} · 年間利用 ${fmt(facility.annualUsage, "台")}`;
      return new maplibre.Marker({ element: pin }).setLngLat(position(facility))
        .setPopup(new maplibre.Popup({ offset: 16 }).setDOMContent(details)).addTo(map);
    });
    return () => { markers.forEach((marker) => marker.remove()); };
  }, [map, parking]);

  const markerItems = useRef<MarkerItem[]>([]);
  useEffect(() => {
    if (!map) return;
    const items = sites.map((site) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "map-point";
      button.dataset.location = site.locationId;
      const focusRing = document.createElement("span");
      focusRing.className = "focus-ring";
      focusRing.setAttribute("aria-hidden", "true");
      const label = document.createElement("span");
      label.className = "site-label";
      label.append(document.createTextNode(shortName(site)));
      const reading = document.createElement("b");
      label.append(reading);
      button.append(focusRing, label);
      button.onclick = (event) => { event.stopPropagation(); status.current.selectSite(site.locationId); };
      const marker = new maplibre.Marker({ element: button }).setLngLat(position(site)).addTo(map);
      return { marker, button, label, reading, sample: { site, value: null, change: { delta: null, rate: null } } };
    });
    markerItems.current = items;
    const layout = () => placeLabels(map, items);
    map.on("move", layout);
    map.on("resize", layout);
    return () => {
      map.off("move", layout);
      map.off("resize", layout);
      items.forEach(({ marker }) => marker.remove());
      markerItems.current = [];
    };
  }, [map, sites]);

  useEffect(() => {
    if (!map) return;
    const items = markerItems.current;
    const data = new Map(samples.map((sample) => [sample.site.locationId, sample]));
    const rank = (item: MarkerItem) => item.sample.site.locationId === primary?.locationId ? 3 :
      item.sample.site.locationId === comparisonId ? 2 : 1;
    for (const item of items) {
      const { button, reading } = item;
      item.sample = data.get(item.sample.site.locationId) ?? item.sample;
      const { site, value, change } = item.sample;
      const state = observationState(value);
      const readingText = mode === "difference"
        ? `${signed(change.delta)} · ${rateLabel(change)}`
        : observationLabel(value);
      const color = mode === "difference" ? diffColor(change.delta, change.rate) : volumeColor(value, maxValue);
      const ratio = value === null || value <= 0 ? 0 : Math.min(1, value / Math.max(1, maxValue));
      const ringRadius = 6 + ratio * 12;
      button.style.setProperty("--site-color", color);
      button.dataset.state = mode === "difference" ? observationState(change.delta === null ? null : Math.abs(change.delta)) : state;
      button.dataset.change = change.delta === null ? "missing" : change.delta < 0 ? "down" : "up";
      button.dataset.focus = rank(item) === 3 ? "primary" : rank(item) === 2 ? "comparison" : "";
      button.dataset.distance = String(mode === "pulse" && state === "positive" ? Math.round(ringRadius + 7) : 13);
      button.style.zIndex = String(rank(item));
      reading.textContent = readingText;
      button.setAttribute("aria-label", `${site.displayName} ${readingText}`);
    }
    items.sort((a, b) => rank(b) - rank(a) || (b.sample.value ?? -1) - (a.sample.value ?? -1));
    placeLabels(map, items);
  }, [map, samples, mode, maxValue, primary, comparisonId, ready]);

  const base = BASEMAPS[basemap];
  return <section className="map-frame" aria-label="観測地点の地図" data-mode={mode} data-motion={reduced ? "reduce" : "full"}
    data-map-ready={ready ? "true" : "false"} data-basemap={basemap} data-ring={primary && radius ? "on" : "off"}>
    <div className="map-canvas" ref={host} />
    <details className="basemap-menu">
      <summary><Icon name="layers" />{synthetic ? "観測地点マップ" : "富山市中心市街地"}</summary>
      <div className="basemap-options">
        {(Object.keys(BASEMAPS) as Basemap[]).map((id) => <button type="button" key={id} aria-pressed={basemap === id}
          onClick={() => { setMapError(""); setFallback(false); setBasemap(id); }}>{BASEMAPS[id].name}</button>)}
        {basemap === "gsi-photo" && <label><input type="checkbox" checked={dim} onChange={(event) => setDim(event.target.checked)} />航空写真を調光</label>}
      </div>
    </details>
    <div className="map-navigation">
      <button type="button" aria-label="北を上に戻す" onClick={() => map?.setBearing(0)}>N<Icon name="north" /></button>
      <button type="button" aria-label="全地点フィット" onClick={() => map && fit(map)}><Icon name="fit" /></button>
    </div>
    <div className="map-credit">{base.url ? <a href={base.url} target="_blank" rel="noreferrer">{base.source}</a> : base.source}</div>
    {fallback && <p className="map-status" role="status">背景タイルを取得できないため経緯度グリッドを表示しています。</p>}
    {mapError && <p className="map-status" role="alert">{mapError}</p>}
  </section>;
}
