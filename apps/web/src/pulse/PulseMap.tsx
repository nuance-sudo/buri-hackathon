import { EventOverview } from "./EventOverview.js";
import type { AreaFocus, AreaSummary } from "./event-areas.js";
import { eventAreas } from "./event-areas.js";
import { noWeather, type CityWeather } from "./weather.js";
import { weatherLighting, updateLighting } from "./lighting.js";
import type { Crowd } from "./motion.js";
import { CityMotion } from "./CityMotion.js";
import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState } from "react";
import * as maplibre from "maplibre-gl";
import type { ExpressionSpecification, GeoJSONSource, LayerSpecification } from "maplibre-gl";
import "maplibre-gl/dist/maplibre-gl.css";
import workerUrl from "maplibre-gl/dist/maplibre-gl-worker.mjs?url";
import type { Location, TramNetwork } from "../../../../src/contracts/models.js";
import { diffColor, observationLabel, observationState, rateLabel, shortName, signed, volumeColor } from "./analysis.js";
import { BASEMAPS, mapStyle, photoPaint } from "./basemaps.js";
import type { Basemap } from "./basemaps.js";
import type { DayEventEntry } from "./Calendar.js";
import { areaCamera, mapCamera, type MapFocus } from "./geometry.js";
import type { Position } from "./geometry.js";
import { Icon } from "./ui.js";
import { densityColorHex, straightLineRing } from "../tram/analysis.js";
import type { TramFeed } from "../tram/analysis.js";
import { TRAM_SOURCES, tramFeatures, tramLayers } from "../tram/map-layers.js";
import { tramStopPopup } from "../tram/stop-popup.js";

declare const __CITY_ASSET__: string;

const cityUrl = () => new URL(__CITY_ASSET__, document.baseURI).href;

// Start alongside the API. MapLibre's worker cannot reliably reuse a document preload.
export function useCityPreload(enabled: boolean) {
  const pending = useRef<Promise<string | null> | null>(null);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    const request = fetch(cityUrl(), { signal: controller.signal })
      .then(response => response.ok ? response.blob() : null)
      .then(blob => blob ? URL.createObjectURL(blob) : null)
      .catch(() => null);
    pending.current = request;
    return () => {
      controller.abort();
      pending.current = null;
      void request.then(url => { if (url) URL.revokeObjectURL(url); });
    };
  }, [enabled]);
  return useCallback<maplibre.RequestTransformFunction>((url, type) => {
    if (type !== "Source" || !pending.current || url !== cityUrl()) return;
    const request = pending.current;
    pending.current = null; // A manual retry should make a fresh request after a failed load.
    return request.then(local => {
      if (!local) throw new Error("City asset unavailable");
      return { url: local };
    });
  }, []);
}

export type Mode = "pulse" | "difference";
export type Sample = { ageLabel?: string; quality?: string; site: Location; value: number | null; change: { delta: number | null; rate: number | null } };

const empty = { type: "FeatureCollection", features: [] } as const;
const collection = (features: object[]) => ({ type: "FeatureCollection", features }) as Parameters<GeoJSONSource["setData"]>[0];
const point = (coordinates: Position, properties: object) => ({
  type: "Feature", geometry: { type: "Point", coordinates }, properties,
});
const polygon = (coordinates: Position[], properties: object) => ({
  type: "Feature", geometry: { type: "Polygon", coordinates: [coordinates] }, properties,
});
const position = (site: { longitude: number; latitude: number }): Position => [site.longitude, site.latitude];

const popupInset = 8;
const popupOptions = {
  padding: { top: popupInset, right: popupInset, bottom: popupInset, left: popupInset },
  maxWidth: "calc(100% - 16px)",
};

function fitPopup(map: maplibre.Map, popup: maplibre.Popup) {
  const frame = map.getContainer().closest(".map-frame");
  if (!frame || !popup.isOpen()) return;
  const element = popup.getElement();
  const bounds = frame.getBoundingClientRect();
  // Measure MapLibre's anchored position before applying the viewport correction.
  element.style.translate = "";
  const box = element.getBoundingClientRect();
  const x = Math.max(bounds.left + popupInset - box.left, Math.min(0, bounds.right - popupInset - box.right));
  const y = Math.max(bounds.top + popupInset - box.top, Math.min(0, bounds.bottom - popupInset - box.bottom));
  element.style.translate = `${x}px ${y}px`;
}

function keepPopupInFrame(map: maplibre.Map, popup: maplibre.Popup) {
  let frame: number | undefined;
  const scheduleFit = () => {
    if (frame !== undefined) return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      fitPopup(map, popup);
    });
  };
  const open = () => {
    map.on("move", scheduleFit);
    map.on("resize", scheduleFit);
    map.on("idle", scheduleFit);
    scheduleFit();
  };
  const close = () => {
    map.off("move", scheduleFit);
    map.off("resize", scheduleFit);
    map.off("idle", scheduleFit);
    if (frame !== undefined) cancelAnimationFrame(frame);
    frame = undefined;
  };
  popup.on("open", open);
  popup.on("close", close);
}

const positive: ExpressionSpecification = ["==", ["get", "status"], "positive"];
const missing: ExpressionSpecification = ["==", ["get", "status"], "missing"];

// Well-spaced Toyama landmarks stay prioritized so visible badges stay stable across hours.
const STABLE_PRIORITY: readonly string[] = ["07", "09", "01", "12", "14", "17", "19", "22", "26", "05"];

const overlays: LayerSpecification[] = [
  { id: "event-fill", type: "fill", source: "event-areas", paint: {
    "fill-color": "#9852fa", "fill-opacity": 0.23,
  } },
  { id: "event-border", type: "line", source: "event-areas", paint: {
    "line-color": "#7939cc", "line-width": 2.5, "line-dasharray": [3, 1.5],
  } },
  { id: "radius-fill", type: "fill", source: "radius", paint: { "fill-color": "#82ecd0", "fill-opacity": 0.10 } },
  { id: "radius-line", type: "line", source: "radius", paint: {
    "line-color": "#94f4d9", "line-width": 2, "line-dasharray": [4, 2],
  } },
  ...tramLayers,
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
  { id: "diff-sites", type: "circle", source: "pulse-sites", filter: ["==", ["get", "mode"], "difference"], paint: {
    "circle-radius": ["case", ["==", ["get", "diffStatus"], "missing"], 5, ["get", "diffRadius"]],
    "circle-color": ["get", "diffColor"],
    "circle-opacity": ["case", ["==", ["get", "diffStatus"], "missing"], 0, 0.94],
    "circle-stroke-width": 1.6,
    "circle-stroke-color": ["case", ["==", ["get", "diffStatus"], "missing"], "#b4bec6", "#132630"],
  } },
];

const CLICK_LAYERS = ["pulse-core", "pulse-ring", "diff-sites"];

maplibre.setWorkerUrl(workerUrl);

export type CameraView = { center: maplibre.LngLat | Position; zoom: number; bearing?: number };
export type MapControls = {
  capture(): CameraView;
  jump(view: CameraView): void;
  showPair: (sites: readonly Location[]) => () => void;
};

interface Props {
  lightTheme?: boolean;
  cityPreload?: maplibre.RequestTransformFunction;
  controls?: React.Ref<MapControls | undefined>;
  crowd?: Crowd;
  weather: CityWeather;
  sites: readonly Location[];
  samples: readonly Sample[];
  mode: Mode;
  reduced: boolean;
  maxValue: number;
  basemap: Basemap;
  setBasemap: (value: Basemap) => void;
  primary?: Location;
  comparisonId?: string;
  radius?: 250 | 500;
  eventDate?: string;
  eventFocus?: AreaFocus;
  eventsOnly?: boolean;
  previewAreas?: readonly { summaries?: AreaSummary[]; event: { name: string; label: string }; ring: Position[] }[];
  activeEvents?: readonly DayEventEntry[];
  focusPoint?: MapFocus;
  selectSite: (id: string) => void;
  synthetic: boolean;
  readingKind?: "予測" | "実測" | "予測差";
  tram: {
    stops: readonly Location[];
    network?: TramNetwork;
    feed: TramFeed;
    date: string;
    hour: number;
  };
}

type MarkerItem = {
  site: Location;
  marker: maplibre.Marker;
  button: HTMLButtonElement;
  label: HTMLSpanElement;
  reading: HTMLElement;
};
type Box = { x: number; y: number; w: number; h: number };

function intersects(a: Box, b: Box) {
  return a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
}

function stablePriority(id: string, primaryId?: string, comparisonId?: string): number {
  if (id === primaryId) return 1000;
  if (id === comparisonId) return 900;
  const idx = STABLE_PRIORITY.indexOf(id);
  return idx >= 0 ? 500 - idx : 100;
}

function placeLabels(map: maplibre.Map, items: MarkerItem[], tramItems: MarkerItem[], primaryId?: string, comparisonId?: string) {
  const container = map.getContainer();
  const { clientWidth, clientHeight } = container;
  if (!clientWidth || !clientHeight) return;
  const ordered = [...items].sort((a, b) =>
    stablePriority(b.site.locationId, primaryId, comparisonId) - stablePriority(a.site.locationId, primaryId, comparisonId) ||
    a.site.locationId.localeCompare(b.site.locationId),
  );
  ordered.push(...tramItems);
  const reserved: Box[] = [
    { x: 0, y: 0, w: 205, h: 58 },
    { x: clientWidth - 55, y: 0, w: 55, h: 106 },
    { x: 0, y: clientHeight - 25, w: clientWidth, h: 25 },
  ];
  const panel = conversationPanel(container);
  if (panel) {
    const rect = container.getBoundingClientRect();
    reserved.push({ x: panel.left - rect.left, y: panel.top - rect.top, w: panel.width, h: panel.height });
  }
  const attribution = container.parentElement?.querySelector(".map-attribution");
  if (attribution) {
    const mapRect = container.getBoundingClientRect();
    const box = attribution.getBoundingClientRect();
    reserved.push(box.width > 0 && box.height > 0
      ? { x: box.left - mapRect.left - 4, y: box.top - mapRect.top - 4, w: box.width + 8, h: box.height + 8 }
      : { x: 0, y: Math.max(0, clientHeight - 36), w: clientWidth, h: 36 });
  }
  if (comparisonId) {
    const bounds = container.getBoundingClientRect();
    container.querySelectorAll(".venue-badge").forEach(badge => {
      const rect = badge.getBoundingClientRect();
      reserved.push({ x: rect.left - bounds.left, y: rect.top - bounds.top, w: rect.width, h: rect.height });
    });
  }
  const positions = ordered.map((item) => map.project(position(item.site)));
  for (const { x, y } of positions) reserved.push({ x: x - 8, y: y - 8, w: 16, h: 16 });
  const fixedDistance = 16;
  ordered.forEach(({ label }, index) => {
    const { x, y } = positions[index];
    // Use fixed conservative width floor so numeric digit changes never flip label side.
    const w = Math.max(label.offsetWidth, 118) + 6;
    const h = Math.max(label.offsetHeight, 24) + 4;
    const offsets = [
      [fixedDistance, -h / 2],
      [-fixedDistance - w, -h / 2],
      [-w / 2, -h - fixedDistance],
      [-w / 2, fixedDistance],
    ];
    // Try additional positions for the selected sites in dense clusters.
    const id = ordered[index].site.locationId;
    const isPair = comparisonId && (id === primaryId || id === comparisonId);
    if (isPair || (id === primaryId && container.closest(".forecast-map"))) {
      for (const distance of [32, 48]) {
        offsets.push([distance, -h / 2], [-distance - w, -h / 2],
          [-w / 2, -h - distance], [-w / 2, distance]);
      }
    }
    if (isPair || index >= items.length) {
      // Try diagonal positions when venue badges or neighbouring pins occupy the nearer slots.
      offsets.push([fixedDistance, -h - fixedDistance], [-w - fixedDistance, -h - fixedDistance],
        [fixedDistance, fixedDistance], [-w - fixedDistance, fixedDistance]);
    }
    const chosen = offsets.find(([dx, dy]) => {
      const box = { x: x + dx, y: y + dy, w, h };
      return box.x >= 6 && box.y >= 6 && box.x + w <= clientWidth - 6 &&
        box.y + h <= clientHeight - 6 && !reserved.some((other) => intersects(box, other));
    });
    label.dataset.hidden = String(!chosen);
    if (chosen) {
      label.style.translate = `${chosen[0] + 2}px ${chosen[1] + 2}px`;
      reserved.push({ x: x + chosen[0], y: y + chosen[1], w, h });
    }
  });
}

function drawerShift(map: maplibre.Map) {
  const container = map.getContainer();
  const drawer = container.closest(".workspace")?.querySelector(".drawer");
  if (!drawer) return 0;
  const frame = container.getBoundingClientRect();
  const overlap = frame.right - drawer.getBoundingClientRect().left;
  // Comparison can sit beside the map. On narrow screens the drawer covers it until dismissed.
  return overlap > 0 && overlap < frame.width - 48 ? overlap / 2 : 0;
}

function conversationPanel(container: HTMLElement) {
  const slot = container.closest(".conversation")?.querySelector(".assistant-slot:not([hidden])");
  return slot && getComputedStyle(slot).visibility !== "hidden" ? slot.getBoundingClientRect() : undefined;
}

// Keep the canvas size and camera fixed when toggling the sheet. Only explicit focus actions use padding.
function focusConversation(map: maplibre.Map, bounds: [Position, Position], maxZoom: number) {
  const container = map.getContainer();
  const panel = conversationPanel(container);
  if (!panel) return false;
  const box = container.getBoundingClientRect();
  const dock = container.closest(".conversation")?.querySelector(".assistant-slot:not([hidden]) .as-panel");
  const below = !!dock || matchMedia("(max-width:790px)").matches;
  const right = below ? 0 : Math.ceil(box.right - panel.left);
  const bottom = below ? Math.max(0, Math.ceil(box.bottom - panel.top)) : 0;
  const inset = Math.max(0, Math.floor(Math.min(100, (box.width - right) * .23, (box.height - bottom) * .25)));
  map.fitBounds(bounds, { padding: { left: inset, top: inset, right: right + inset, bottom: bottom + inset },
    maxZoom, bearing: 0, duration: 0 });
  if (below) {
    const edge = dock ? panel.top : container.parentElement?.querySelector(".map-attribution")?.getBoundingClientRect().top ?? panel.top;
    map.easeTo({ center: [(bounds[0][0] + bounds[1][0]) / 2, (bounds[0][1] + bounds[1][1]) / 2],
      offset: [0, (edge - box.top + 40 - box.height) / 2], duration: 0 });
  }
  return true;
}

export function PulseMap(props: Props) {
  const { sites, samples, mode, reduced, maxValue, basemap, setBasemap, primary,
    comparisonId, radius, activeEvents, focusPoint, selectSite, synthetic, readingKind, tram } = props;
  const effect = synthetic ? noWeather : props.weather;
  const lighting = useMemo(() => {
    const base = weatherLighting(tram.hour, effect);
    if (!props.lightTheme || base.label === "夜") return base;
    const evening = base.label === "夕方";
    return { ...base, sky: evening ? "#ebddea" : "#e0e8f3", park: "#b0dfca", water: "#86bcf1", bank: "#70afea",
      street: "#fafcff", avenue: "#ffffff", low: evening ? "#f2eeed" : "#edf3fb",
      high: evening ? "#ffefe0" : "#ffffff", strength: .24 };
  }, [tram.hour, effect, props.lightTheme]);
  const styleHour = useRef(tram.hour);
  styleHour.current = tram.hour;
  const host = useRef<HTMLDivElement>(null);
  const [map, setMap] = useState<maplibre.Map>();
  const [ready, setReady] = useState(false);
  const [dim, setDim] = useState(true);
  const [fallback, setFallback] = useState(false);
  const [mapError, setMapError] = useState("");
  const [selection,selectAreas] = useState<{date?:string;ids:number[]}>();
  const closeAreas = useCallback(()=>selectAreas(undefined),[]);
  const [selectedStop, setSelectedStop] = useState<string>();
  const popupRef = useRef<maplibre.Popup | null>(null);
  const camera = useMemo(() => mapCamera(sites), [sites]);
  const status = useRef({ eventDate:props.eventDate, basemap, selectSite, setBasemap, primaryId: primary?.locationId, comparisonId });
  status.current = { eventDate:props.eventDate, basemap, selectSite, setBasemap, primaryId: primary?.locationId, comparisonId };

  useImperativeHandle(props.controls, () => map && ({
    capture: () => ({ center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing() }),
    jump: (view: CameraView) => { map.stop(); map.jumpTo(view); },
    showPair(pair) {
      map.stop();
      const previous = { center: map.getCenter(), zoom: map.getZoom(), bearing: map.getBearing() };
      const { bounds } = mapCamera(pair);
      if (bounds && !focusConversation(map, bounds, 17)) map.fitBounds(bounds, {
        padding: Math.min(100, Math.floor(Math.min(map.getContainer().clientWidth, map.getContainer().clientHeight) * .25)),
        maxZoom: 17, bearing: 0, duration: reduced ? 0 : 400,
      });
      return () => map.jumpTo(previous);
    },
  }), [map, reduced]);

  function fit(target: maplibre.Map) {
    if (!camera.bounds || focusConversation(target, camera.bounds, 16)) return;
    target.fitBounds(camera.bounds, {
      padding: Math.min(92, Math.floor(target.getContainer().clientHeight * 0.21)),
      bearing: 0, maxZoom: synthetic ? 16.2 : 16, duration: 0,
    });
  }

  useEffect(() => {
    if (!host.current) return;
    const initial = areaCamera(sites, "1") ?? areaCamera(sites, sites[0].areaId);
    let instance: maplibre.Map;
    try {
      instance = new maplibre.Map({
        container: host.current, ...initial, pitch: 48, minPitch: 48, maxPitch: 48, touchPitch: false, pitchWithRotate: false,
        transformRequest: props.cityPreload,
        attributionControl: false, fadeDuration: 0, renderWorldCopies: false,
        canvasContextAttributes: { preserveDrawingBuffer: true, antialias: true, failIfMajorPerformanceCaveat: false },
      });
    } catch {
      setMapError("地図の WebGL 描画を開始できませんでした。");
      return;
    }
    const observer = new ResizeObserver(() => instance.resize());
    observer.observe(host.current);
    instance.on("error", (event) => {
      const active = status.current;
      if ("sourceId" in event && event.sourceId === "city") {
        if (active.basemap === "city-3d") {
          setMapError("街並みデータを読み込めないためグリッドに切り替えました。");
          active.setBasemap("offline-grid");
        }
        return;
      }
      if (active.basemap === "city-3d") return;
      const tileError = ("sourceId" in event && event.sourceId === "gsi") ||
        /fetch|tile|network/i.test(event.error.message);
      if (tileError) {
        // In-flight tile requests may still fail after switching to the local grid.
        if (active.basemap === "offline-grid") return;
        setFallback(true);
        active.setBasemap("offline-grid");
      } else if (active.basemap === "offline-grid") {
        setMapError("地図の描画に失敗しました。背景地図を選び直してください。");
      }
    });
    instance.on("click", (event) => {
      closeAreas();
      const layers = CLICK_LAYERS.filter((layer) => instance.getLayer(layer));
      const hit = layers.length && instance.queryRenderedFeatures(event.point, { layers }).find((feature) => feature.properties?.id);
      if (hit) {
        setSelectedStop(undefined);
        status.current.selectSite(String(hit.properties.id));
        return;
      }
      const stop = instance.getLayer("tram-stops") &&
        instance.queryRenderedFeatures(event.point, { layers: ["tram-stops"] }).find((feature) => feature.properties?.id);
      setSelectedStop(stop ? String(stop.properties.id) : undefined);
      if (!stop && instance.getLayer("event-fill")) {
        const hits = instance.queryRenderedFeatures(event.point,{layers:["event-fill"]});
        const ids = [...new Set(hits.map(hit=>Number(hit.properties?.areaIndex)).filter(Number.isInteger))];
        if (ids.length) selectAreas({date:status.current.eventDate,ids});
      }
    });
    setMap(instance);
    return () => { observer.disconnect(); instance.remove(); };
  }, [camera]);

  useEffect(() => {
    if (!map) return;
    const markReady = () => setReady(true);
    function install() {
      if (!map || map.getSource("radius")) return;
      for (const name of ["radius", "event-areas", "pulse-sites", ...TRAM_SOURCES]) {
        map.addSource(name, { type: "geojson", data: { ...empty, features: [] } });
      }
      for (const layer of overlays) map.addLayer(layer);
      map.once("idle", markReady);
    }
    setReady(false);
    if (basemap !== "offline-grid") { setMapError(""); setFallback(false); }
    map.on("style.load", install);
    map.setStyle(mapStyle(basemap, camera.center, true, cityUrl(), styleHour.current), { diff: false });
    return () => { map.off("style.load", install); map.off("idle", markReady); };
  }, [map, basemap, camera]);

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
    if (basemap === "city-3d" && map.getLayer("city-buildings")) updateLighting(map, lighting);
    if (basemap === "gsi-photo" && map.getLayer("raster")) {
      for (const name of Object.keys(photoPaint) as (keyof typeof photoPaint)[]) {
        map.setPaintProperty("raster", name, dim ? photoPaint[name] : name === "raster-brightness-max" ? 1 : 0);
      }
    }
  }, [map, ready, basemap, dim, lighting]);

  useEffect(() => {
    if (!map || !focusPoint) return;
    setSelectedStop(undefined);
    const shift = focusPoint.drawer ? drawerShift(map) : 0;
    map.easeTo({ center: focusPoint.center, zoom: focusPoint.zoom ?? Math.max(map.getZoom(), 15.2),
      offset: [-shift, 0], duration: reduced ? 0 : 450 });
  }, [map, focusPoint, reduced]);

  const popupStop = tram.stops.find((stop) => stop.locationId === selectedStop);
  useEffect(() => {
    if (!map || !popupStop) return;
    const popup = new maplibre.Popup({ ...popupOptions, offset: 14, closeOnClick: false, focusAfterOpen: false })
      .setLngLat(position(popupStop));
    keepPopupInFrame(map, popup);
    const close = () => setSelectedStop(undefined);
    popup.on("close", close);
    popupRef.current = popup;
    return () => {
      popupRef.current = null;
      popup.off("close", close);
      popup.remove();
    };
  }, [map, popupStop]);

  useEffect(() => {
    if (!map || !popupStop || !popupRef.current) return;
    const popup = popupRef.current;
    popup.setDOMContent(tramStopPopup(popupStop, sites, tram.network, tram.feed, tram.hour, tram.date));
    if (popup.isOpen()) fitPopup(map, popup);
    else popup.addTo(map);
  }, [map, popupStop, sites, tram.network, tram.feed, tram.hour, tram.date]);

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
  }, [map, ready, samples, mode, maxValue]);

  useEffect(() => {
    if (!map || !ready) return;
    const range = primary && radius ? [polygon(straightLineRing(position(primary), radius), {})] : [];
    (map.getSource("radius") as GeoJSONSource | undefined)?.setData(collection(range));
  }, [map, ready, primary, radius]);

  const areas = useMemo(() => props.previewAreas ?? eventAreas(props.eventDate), [props.previewAreas, props.eventDate]);
  useEffect(() => {
    if (!map || !ready) return;
    const features = areas.map(({ ring, event },areaIndex) => polygon(ring, { name: event.name,areaIndex }));
    (map.getSource("event-areas") as GeoJSONSource | undefined)?.setData(collection(features));
  }, [map, ready, areas]);

  useEffect(()=>closeAreas(),[areas,props.eventDate,closeAreas]);
  const overview = selection && selection.date===props.eventDate
    ? selection.ids.flatMap(id=>props.previewAreas?.[id]?.summaries ?? []) : [];
  const fitAreas = useCallback((points: Position[]) => {
    if (!map || !points.length) return;
    const { bounds } = mapCamera(points.map(([longitude,latitude])=>({longitude,latitude})));
    if (bounds && !focusConversation(map,bounds,17)) map.fitBounds(bounds,{
      maxZoom:17, padding:Math.min(points.length>70?26:76,map.getCanvas().clientWidth*.2,map.getCanvas().clientHeight*.22),
      bearing:0, duration:reduced ? 0 : 350,
    });
  },[map,reduced]);
  // Loading a schedule or changing the date must not override the station
  // view, a manual pan, or the place selected in the conversation.
  const focus = props.eventFocus;
  useEffect(()=>{
    if (map && ready && focus) fitAreas([focus,...focus.additional ?? []].flatMap(f=>f.ring));
  },[map,ready,focus,fitAreas]);

  useEffect(()=>{
    if (!ready || !map || !props.eventDate || (areas.length<2 && !focus)) return;
    const focused = focus ? [focus,...focus.additional ?? []] : [];
    const pins = areas.map(({ring,event},i)=>{
      const button = document.createElement("button");
      button.className="event-number";
      const match = focused.find(f=>JSON.stringify(f.ring)===JSON.stringify(ring));
      if (match) {
        button.classList.add("event-focus");
        button.textContent=match.venue;
        button.title=match.venue+" · "+event.name;
      } else {
        button.textContent=String(i+1);
        button.title=event.label+" · "+event.name;
      }
      button.setAttribute("aria-label",button.title);
      button.onclick=e=>{
        e.stopPropagation();
        setSelectedStop(undefined);
        selectAreas({date:props.eventDate,ids:[i]});
        fitAreas(ring);
      };
      const {center}=mapCamera(ring.map(([longitude,latitude])=>({longitude,latitude})));
      const pin = new maplibre.Marker({element:button,anchor:"bottom"}).setLngLat(center).addTo(map);
      return {pin,center};
    });
    // Fan out nearby labels at city scale. Keep every area at its true position.
    function arrange() {
      if (!map) return;
      const placed: Position[] = [];
      for (const {pin,center} of pins) {
        const {x,y}=map.project(center);
        for (const dx of [0,24,-24,48,-48,72,-72,96,-96]) {
          if (placed.some(([a,b])=>Math.hypot(x+dx-a,y-b)<23.5)) continue;
          placed.push([x+dx,y]);
          pin.setOffset([dx,0]);
          break;
        }
      }
    }
    arrange();
    map.on("moveend",arrange);
    return ()=>{map.off("moveend",arrange);pins.forEach(({pin})=>pin.remove());};
  },[map,ready,areas,fitAreas,props.eventDate,focus]);

  const departures = tram.feed.byHour.get(tram.hour);
  useEffect(() => {
    if (!map || !ready) return;
    const features = tramFeatures(tram.network, tram.stops, departures);
    for (const source of TRAM_SOURCES) {
      (map.getSource(source) as GeoJSONSource | undefined)?.setData(collection(features[source]));
    }
  }, [map, ready, tram.network, tram.stops, departures]);

  // Active event venue pins on the map
  useEffect(() => {
    if (!map) return;
    const byVenue = new Map<string, { venue: Location; entries: DayEventEntry[] }>();
    for (const entry of activeEvents ?? []) {
      if (!entry.venue) continue;
      const existing = byVenue.get(entry.venue.locationId);
      if (existing) existing.entries.push(entry);
      else byVenue.set(entry.venue.locationId, { venue: entry.venue, entries: [entry] });
    }
    const markers = [...byVenue.values()].map(({ venue, entries }) => {
      const pin = document.createElement("button");
      pin.type = "button";
      pin.className = "venue-pin";
      pin.dataset.venue = venue.locationId;
      pin.setAttribute("aria-label", `イベント開催地 ${venue.displayName}`);
      const badge = document.createElement("span");
      badge.className = "venue-badge";
      badge.textContent = `★ ${venue.displayName}`;
      pin.append(badge);

      const details = document.createElement("div");
      details.className = "map-popup-card";
      const heading = document.createElement("strong");
      heading.textContent = `開催地: ${venue.displayName}`;
      details.append(heading);
      for (const { event, session } of entries) {
        const line = document.createElement("p");
        const start = session.startTimeJst?.slice(0, 5);
        const end = session.endTimeJst?.slice(0, 5);
        const time = start && end ? `${start}–${end}` : start ? `${start}〜` : "時刻枠未記載";
        line.textContent = `${event.eventName}（${time}）`;
        details.append(line);
      }
      const note = document.createElement("small");
      note.textContent = `${venue.coordinateBasisNote}（${venue.coordinatePrecision}）`;
      details.append(note);
      const popup = new maplibre.Popup({ ...popupOptions, offset: 18 }).setDOMContent(details);
      keepPopupInFrame(map, popup);
      return new maplibre.Marker({ element: pin, anchor: "bottom", offset: [0, -16] }).setLngLat(position(venue))
        .setPopup(popup).addTo(map);
    });
    return () => { markers.forEach((marker) => marker.remove()); };
  }, [map, activeEvents]);

  const markerItems = useRef<MarkerItem[]>([]);
  const tramItems = useRef<MarkerItem[]>([]);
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
      button.onclick = (event) => {
        event.stopPropagation();
        setSelectedStop(undefined);
        closeAreas();
        status.current.selectSite(site.locationId);
      };
      const marker = new maplibre.Marker({ element: button }).setLngLat(position(site)).addTo(map);
      return { site, marker, button, label, reading };
    });
    markerItems.current = items;
    const layout = () => placeLabels(map, items, tramItems.current, status.current.primaryId, status.current.comparisonId);
    const slot = map.getContainer().closest(".conversation")?.querySelector(".assistant-slot");
    const observer = slot && new ResizeObserver(layout);
    if (slot) observer?.observe(slot);
    map.on("move", layout);
    map.on("resize", layout);
    return () => {
      observer?.disconnect();
      map.off("move", layout);
      map.off("resize", layout);
      items.forEach(({ marker }) => marker.remove());
      markerItems.current = [];
    };
  }, [map, sites]);

  useEffect(() => {
    if (!map) return;
    const majorIds = tram.network?.majorStopIds ?? [];
    const items = majorIds.flatMap((id) => {
      const site = tram.stops.find((stop) => stop.locationId === id);
      if (!site) return [];
      const anchor = document.createElement("div");
      anchor.className = "tram-label-anchor";
      const button = document.createElement("button");
      button.type = "button";
      button.className = "site-label tram-label";
      button.dataset.tramStop = id;
      const reading = document.createElement("b");
      const track = document.createElement("span");
      track.className = "tram-meter";
      track.setAttribute("aria-hidden", "true");
      track.append(document.createElement("i"));
      button.append(document.createTextNode(site.displayName), reading, track);
      button.onclick = (event) => { event.stopPropagation(); setSelectedStop(id); };
      anchor.append(button);
      const marker = new maplibre.Marker({ element: anchor }).setLngLat(position(site)).addTo(map);
      return [{ site, marker, button, label: button, reading }];
    });
    tramItems.current = items;
    return () => {
      items.forEach(({ marker }) => marker.remove());
      tramItems.current = [];
    };
  }, [map, tram.network, tram.stops]);

  useEffect(() => {
    for (const { site, button, reading } of tramItems.current) {
      const count = departures?.get(site.locationId) ?? null;
      button.dataset.schedule = count === null ? "missing" : count === 0 ? "zero" : "active";
      button.style.setProperty("--tram-color", densityColorHex(count));
      button.style.setProperty("--tram-fill", `${Math.min(count ?? 0, 32) / 32 * 100}%`);
      reading.textContent = count === null ? (readingKind ? "電停" : "データなし") : `${count}本/時`;
      button.setAttribute("aria-label", `${site.displayName} · GTFS 予定発車 ${count === null ? "データなし" : reading.textContent}`);
    }
  }, [map, tram.network, tram.stops, departures, readingKind]);

  // Update text and colors on hourly change WITHOUT reshuffling label positions
  useEffect(() => {
    if (!map) return;
    const items = markerItems.current;
    const data = new Map(samples.map((sample) => [sample.site.locationId, sample]));
    for (const item of items) {
      const { button, reading, site } = item;
      const sample = data.get(site.locationId);
      const value = sample?.value ?? null;
      const change = sample?.change ?? { delta: null, rate: null };
      const state = observationState(value);
      const readingText = mode === "difference"
        ? `${signed(change.delta)} · ${rateLabel(change)}`
        : readingKind === "予測" ? value === null ? "予測なし" : Math.round(value).toLocaleString("ja-JP")
        : sample?.ageLabel && value === null ? sample.quality ?? "分類なし"
        : observationLabel(value);
      const color = mode === "difference" ? diffColor(change.delta, change.rate) : volumeColor(value, maxValue);
      const rank = site.locationId === primary?.locationId ? 3 : site.locationId === comparisonId ? 2 : 1;
      button.style.setProperty("--site-color", color);
      button.dataset.state = mode === "difference" ? observationState(change.delta === null ? null : Math.abs(change.delta)) : state;
      button.dataset.change = change.delta === null ? "missing" : change.delta < 0 ? "down" : "up";
      button.dataset.focus = rank === 3 ? "primary" : rank === 2 ? "comparison" : "";
      button.style.zIndex = String(rank);
      reading.textContent = readingText;
      button.setAttribute("aria-label", [site.displayName, readingKind, sample?.ageLabel, readingText].filter(Boolean).join(" "));
    }
  }, [map, samples, mode, maxValue, primary, comparisonId, readingKind]);

  const attribution = useMemo(() => {
    const meta = BASEMAPS[basemap];
    if (!meta.url || basemap === "city-3d") return null;
    const note = dim ? "（調光加工）" : "";
    const title = !dim ? "国土地理院 シームレス空中写真" : meta.source;
    return { note, title };
  }, [basemap, dim]);

  // Re-run label collision placement ONLY on stable structural changes (NOT hourly value ticks)
  useEffect(() => {
    if (!map || !ready) return;
    placeLabels(map, markerItems.current, tramItems.current, primary?.locationId, comparisonId);
  }, [map, ready, sites, mode, primary?.locationId, comparisonId, tram.stops, tram.network, basemap, dim]);

  return <section className="map-frame" aria-label="観測地点の地図" data-mode={mode} data-motion={reduced ? "reduce" : "full"}
    data-tram-validity={tram.feed.validityStatus}
    data-map-ready={ready ? "true" : "false"} data-basemap={basemap} data-ring={primary && radius ? "on" : "off"}>
    <div className="map-canvas" ref={host} />
    {ready && map && !synthetic && !props.eventsOnly && <CityMotion crowd={props.crowd} weather={effect} map={map} date={tram.date}
      hour={tram.hour} feed={tram.feed} difference={mode === "difference"} samples={samples} />}
    {ready && map && areas.length > 0 && <details className="event-areas" key={props.eventDate}>
      <summary>開催エリア · {areas.length}か所</summary>
      <div>
        <button type="button" onClick={e=>{closeAreas();fitAreas(areas.flatMap(a=>a.ring));e.currentTarget.closest("details")?.removeAttribute("open");}}>全エリアを表示</button>
        {areas.map(({ event, ring }, index) => <button type="button" key={event.name + index}
          title={event.name} onClick={e=>{
            setSelectedStop(undefined);
            selectAreas({date:props.eventDate,ids:[index]});
            fitAreas(ring);
            e.currentTarget.closest("details")?.removeAttribute("open");
          }}>{areas.length>1 ? (index+1)+"　" : ""}{event.label}<span>{event.name}</span></button>)}
      </div>
    </details>}
    {overview.length>0 && <EventOverview key={selection?.ids.join("-")} items={overview} close={closeAreas}/>}
    <details className="basemap-menu" key={basemap}>
      <summary><Icon name="layers" />{basemap === "city-3d" ? `3D街並み · ${lighting.label}` : synthetic ? "観測地点マップ" : "富山市中心市街地"}</summary>
      <div className="basemap-options">
        {(["city-3d", "gsi-photo"] as const).map((id) => <button type="button" key={id} aria-pressed={basemap === id}
          onClick={() => { setMapError(""); setFallback(false); setBasemap(id); }}>{BASEMAPS[id].name}</button>)}
        {basemap === "gsi-photo" && <label><input type="checkbox" checked={dim} onChange={(event) => setDim(event.target.checked)} />航空写真を調光</label>}
      </div>
    </details>
    <div className="map-navigation">
      <button type="button" aria-label="北を上に戻す" onClick={() => map?.setBearing(0)}>N<Icon name="north" /></button>
      <button type="button" aria-label="全地点フィット" onClick={() => map && fit(map)}><Icon name="fit" /></button>
    </div>
    {(attribution || !synthetic || basemap === "city-3d") && (
      <p className="map-attribution">
        {attribution && <span><a href="https://maps.gsi.go.jp/development/ichiran.html" target="_blank" rel="noopener noreferrer" title={attribution.title}>国土地理院</a>
          {attribution.note}</span>}
        {basemap === "city-3d" && <span>建物・道路 <a href={BASEMAPS["city-3d"].url} target="_blank" rel="noreferrer">© OpenStreetMap contributors</a>
          {" · 富山市資料ほか · 高さは推定・縮尺調整あり"}</span>}
        {!synthetic && <span>
          <a href="https://toyama-ai.com/toyama_aicamera/" target="_blank" rel="noreferrer">富山市 AI カメラ人流データ</a>
          {" · 地点は参照位置"}{basemap !== "city-3d" && <> · <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">© OpenStreetMap contributors</a></>}
        </span>}
      </p>
    )}
    {fallback && basemap === "offline-grid" && !mapError && <p className="map-status" role="status">背景タイルを取得できないため経緯度グリッドを表示しています。</p>}
    {mapError && <p className="map-status" role="alert">{mapError}</p>}
  </section>;
}
