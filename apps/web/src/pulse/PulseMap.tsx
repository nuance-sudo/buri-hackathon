import { useEffect, useMemo, useRef, useState } from "react";
import * as maplibre from "maplibre-gl";
import type { GeoJSONSource, LayerSpecification } from "maplibre-gl";
import { Protocol } from "pmtiles";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { Location, MeshProfileItem, ParkingFacility } from "../../../../src/contracts/models.js";
import { areaColor, fmt, observationLabel, observationState, rateLabel, shortName, signed } from "./analysis.js";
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

const overlays: LayerSpecification[] = [
  { id: "mesh-fill", type: "fill", source: "mesh", paint: { "fill-color": ["get", "color"], "fill-opacity": 0.65 } },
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
    "fill-extrusion-color": ["get", "color"], "fill-extrusion-height": ["get", "height"], "fill-extrusion-opacity": 0.88,
  } },
];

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
  for (const { x, y } of positions) reserved.push({ x: x - 7, y: y - 7, w: 14, h: 14 });
  items.forEach(({ button, label }, index) => {
    const { x, y } = positions[index];
    const w = label.offsetWidth + 4;
    const h = label.offsetHeight + 4;
    const distance = Math.max(14, Number(button.dataset.distance) || 0);
    const offsets = [[distance, -h / 2], [-distance - w, -h / 2], [-w / 2, -h - distance], [-w / 2, distance]];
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
      const layers = ["flow-columns", "flow-heat"].filter((layer) => instance.getLayer(layer));
      if (!layers.length) return;
      const hit = instance.queryRenderedFeatures(event.point, { layers }).find((feature) => feature.properties.id);
      if (hit) status.current.selectSite(String(hit.properties.id));
    });
    setMap(instance);
    return () => { observer.disconnect(); instance.remove(); };
  }, [camera]);

  useEffect(() => {
    if (!map) return;
    function install() {
      if (!map || map.getSource("mesh")) return;
      for (const name of ["mesh", "radius", "heat", "columns"]) {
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
    const features = samples.flatMap(({ site, value }) => {
      if (value === null || value <= 0) return [];
      const color = areaColor(site.areaId);
      const weight = Math.sqrt(value / maxValue);
      return [{ site, color, weight }];
    });
    (map.getSource("heat") as GeoJSONSource | undefined)?.setData(collection(mode === "heat"
      ? features.map(({ site, weight }) => point(position(site), { weight })) : []));
    (map.getSource("columns") as GeoJSONSource | undefined)?.setData(collection(mode === "columns"
      ? features.map(({ site, weight, color }) => polygon(metersRing(position(site), 7 + weight * 6, 8), {
        id: site.locationId, color, height: 20 + 155 * weight,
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
      button.style.setProperty("--site-color", areaColor(site.areaId));
      button.dataset.location = site.locationId;
      const rings = document.createElement("span");
      rings.className = "rings";
      rings.setAttribute("aria-hidden", "true");
      for (const name of ["outer", "middle", "inner", "core"]) {
        const ring = document.createElement("i");
        ring.className = name;
        rings.append(ring);
      }
      const label = document.createElement("span");
      label.className = "site-label";
      label.append(document.createTextNode(shortName(site)));
      const reading = document.createElement("b");
      label.append(reading);
      button.append(rings, label);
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
      const size = 16 + Math.sqrt((value ?? 0) / maxValue) * 78;
      button.dataset.state = mode === "difference" ? observationState(change.delta === null ? null : Math.abs(change.delta)) : state;
      button.dataset.change = change.delta === null ? "missing" : change.delta < 0 ? "down" : "up";
      button.dataset.focus = rank(item) === 3 ? "primary" : rank(item) === 2 ? "comparison" : "";
      button.dataset.distance = String(mode === "pulse" && state === "positive" ? size * 0.45 + 5 : 15);
      button.style.setProperty("--pulse-size", `${size}px`);
      button.style.zIndex = String(rank(item));
      reading.textContent = readingText;
      button.setAttribute("aria-label", `${site.displayName} ${readingText}`);
    }
    items.sort((a, b) => rank(b) - rank(a) || (b.sample.value ?? -1) - (a.sample.value ?? -1));
    placeLabels(map, items);
  }, [map, samples, mode, maxValue, primary, comparisonId, ready]);

  const base = BASEMAPS[basemap];
  return <section className="map-frame" aria-label="観測地点の地図" data-mode={mode} data-motion={reduced ? "reduce" : "full"}
    data-map-ready={ready ? "true" : "false"} data-basemap={basemap} data-mesh={mesh?.length ? "on" : "off"}>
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
