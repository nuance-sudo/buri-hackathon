import { cityLayers, cityLight, cityLighting } from "./lighting.js";
import type { LayerSpecification, StyleSpecification } from "maplibre-gl";
import type { Position } from "./geometry.js";

export const BASEMAPS = {
  "gsi-photo": { name: "航空写真", source: "国土地理院 シームレス空中写真（調光加工）", url: "https://maps.gsi.go.jp/development/ichiran.html" },
  "city-3d": { name: "3D街並み", source: "建物・道路 © OpenStreetMap contributors（ODbL）／富山市再開発資料ほか。高さは推定を含む縮尺調整表示", url: "https://www.openstreetmap.org/copyright" },
  "offline-grid": { name: "経緯度グリッド", source: "ローカル経緯度グリッド", url: "" },
} as const;

export type Basemap = keyof typeof BASEMAPS;

export function initialBasemap(query: string | null, configured: string | undefined, synthetic: boolean): Basemap {
  for (const value of [query, configured]) {
    if (value && Object.hasOwn(BASEMAPS, value)) return value as Basemap;
  }
  return synthetic ? "offline-grid" : "city-3d";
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

export function mapStyle(mode: Basemap, center: Position, dim: boolean, cityUrl = "", hour = 12): StyleSpecification {
  const layers: LayerSpecification[] = [{ id: "background", type: "background", paint: { "background-color": "#10242c" } }];
  const style: StyleSpecification = { version: 8, sources: {}, layers };
  if (mode === "city-3d") {
    if (!cityUrl) throw new Error("Missing city asset URL");
    style.sources.city = { type: "geojson", data: cityUrl, maxzoom: 17, tolerance: 0.35 };
    const palette = cityLighting(hour);
    style.light = cityLight(palette);
    style.layers = cityLayers(palette);
  } else if (mode === "offline-grid") {
    style.sources.grid = { type: "geojson", data: { type: "FeatureCollection", features: grid(center) } };
    layers.push({ id: "grid", type: "line", source: "grid", paint: {
      "line-color": ["case", ["get", "major"], "#42646e", "#28434d"], "line-opacity": 0.72,
    } });
  } else {
    style.sources.gsi = { type: "raster", tiles: [endpoint + "seamlessphoto/{z}/{x}/{y}.jpg"], tileSize: 256, maxzoom: 18 };
    layers.push({ id: "raster", type: "raster", source: "gsi", paint: dim ? photoPaint : {} });
  }
  return style;
}
