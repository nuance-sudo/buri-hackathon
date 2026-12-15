import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { Position } from "./geometry.js";

export const BASEMAPS = {
  "gsi-photo": { name: "航空写真", source: "国土地理院 シームレス空中写真（調光加工）", url: "https://maps.gsi.go.jp/development/ichiran.html" },
  "gsi-pmtiles-dark": { name: "ベクトル・ダーク", source: "国土地理院 最適化ベクトルタイル（配色加工・建物は一律10mの参考表示）", url: "https://github.com/gsi-cyberjapan/optimal_bvmap" },
  "gsi-pale": { name: "淡色地図", source: "国土地理院 地理院タイル（淡色地図）", url: "https://maps.gsi.go.jp/development/ichiran.html" },
  "city-3d": { name: "3D街並み", source: "建物・道路 © OpenStreetMap contributors（ODbL）／富山市再開発資料ほか。高さは推定を含む縮尺調整表示", url: "https://www.openstreetmap.org/copyright" },
  "offline-grid": { name: "経緯度グリッド", source: "ローカル経緯度グリッド", url: "" },
} as const;

export type Basemap = keyof typeof BASEMAPS;

export function initialBasemap(query: string | null, configured: string | undefined, synthetic: boolean): Basemap {
  for (const value of [query, configured]) {
    if (value && Object.hasOwn(BASEMAPS, value)) return value as Basemap;
  }
  return synthetic ? "offline-grid" : "gsi-photo";
}

const endpoint = "https://cyberjapandata.gsi.go.jp/xyz/";
export const photoPaint = { "raster-brightness-max": 0.56, "raster-saturation": -0.35, "raster-contrast": 0.12 };

function grid([lon, lat]: Position) {
  const step = 0.001;
  const x = Math.round(lon / step) * step;
  const y = Math.round(lat / step) * step;
  return Array.from({ length: 81 }, (_, index) => {
    const offset = (index - 40) * step;
    const properties = { major: index % 5 === 0 };
    return [
      { type: "Feature" as const, properties, geometry: {
        type: "LineString" as const, coordinates: [[x + offset, y - 0.04], [x + offset, y + 0.04]],
      } },
      { type: "Feature" as const, properties, geometry: {
        type: "LineString" as const, coordinates: [[x - 0.04, y + offset], [x + 0.04, y + offset]],
      } },
    ];
  }).flat();
}

export function mapStyle(mode: Basemap, center: Position, dim: boolean, cityUrl = ""): StyleSpecification {
  const layers: LayerSpecification[] = [{ id: "background", type: "background", paint: { "background-color": "#10242c" } }];
  const style: StyleSpecification = { version: 8, sources: {}, layers };
  if (mode === "city-3d") {
    if (!cityUrl) throw new Error("Missing city asset URL");
    style.sources.city = { type: "geojson", data: cityUrl, maxzoom: 17, tolerance: 0.35 };
    layers.push(
      { id: "city-roads", type: "line", source: "city", filter: ["has", "major"], paint: {
        "line-color": ["case", ["get", "major"], "#49646c", "#2c464f"],
        "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.7, 16, ["case", ["get", "major"], 6, 2], 19, 16],
      } },
      { id: "city-buildings", type: "fill-extrusion", source: "city", filter: ["has", "h"], paint: {
        "fill-extrusion-color": ["interpolate", ["linear"], ["get", "h"], 0, "#354e58", 32, "#739295"],
        "fill-extrusion-height": ["get", "h"], "fill-extrusion-opacity": 0.85,
      } },
    );
  } else if (mode === "offline-grid") {
    style.sources.grid = { type: "geojson", data: { type: "FeatureCollection", features: grid(center) } };
    layers.push({ id: "grid", type: "line", source: "grid", paint: {
      "line-color": ["case", ["get", "major"], "#42646e", "#28434d"], "line-opacity": 0.72,
    } });
  } else if (mode === "gsi-pmtiles-dark") {
    style.sources.gsi = { type: "vector", url: `pmtiles://${endpoint}optimal_bvmap-v1/optimal_bvmap-v1.pmtiles`, minzoom: 4, maxzoom: 16 };
    layers.push(
      { id: "water", type: "fill", source: "gsi", "source-layer": "WA", paint: { "fill-color": "#193d4d" } },
      { id: "river", type: "line", source: "gsi", "source-layer": "RvrCL", paint: { "line-color": "#346378" }, minzoom: 10 },
      { id: "roads", type: "line", source: "gsi", "source-layer": "RdCL", paint: {
        "line-color": "#3a4c53", "line-width": ["interpolate", ["linear"], ["zoom"], 10, 0.4, 14, 1.1, 18, 4],
      } },
      { id: "rail", type: "line", source: "gsi", "source-layer": "RailCL", paint: {
        "line-color": "#75868d", "line-dasharray": [3, 2], "line-width": 1.25,
      } },
      { id: "buildings", type: "fill-extrusion", source: "gsi", "source-layer": "BldA", minzoom: 14, paint: {
        "fill-extrusion-color": "#4b626a", "fill-extrusion-height": 10, "fill-extrusion-opacity": 0.66,
      } },
    );
  } else {
    const tiles = mode === "gsi-photo" ? "seamlessphoto/{z}/{x}/{y}.jpg" : "pale/{z}/{x}/{y}.png";
    style.sources.gsi = { type: "raster", tiles: [endpoint + tiles], tileSize: 256, maxzoom: 18 };
    layers.push({ id: "raster", type: "raster", source: "gsi", paint: mode === "gsi-photo" && dim ? photoPaint : {} });
  }
  return style;
}
