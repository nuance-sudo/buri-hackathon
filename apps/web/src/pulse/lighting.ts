import type { LayerSpecification, LightSpecification, Map as CityMap } from "maplibre-gl";

// JST hour bands are visual presets, not astronomical sunrise or sunset times.
export function cityLighting(hour: number) {
  if (hour >= 5 && hour < 10) return {
    label: "朝", sky: "#233d48", park: "#397460", water: "#2584a0", bank: "#63b8c4",
    street: "#526b73", avenue: "#849394", low: "#586f75", high: "#a1afa6",
    sun: "#ffdfa8", azimuth: 95, polar: 68, strength: 0.48, lamps: false,
  };
  if (hour >= 10 && hour < 16) return {
    label: "昼", sky: "#2c4550", park: "#418459", water: "#197fae", bank: "#56badb",
    street: "#647e87", avenue: "#97aab0", low: "#68818b", high: "#b1c8cd",
    sun: "#fff9ec", azimuth: 180, polar: 28, strength: 0.38, lamps: false,
  };
  if (hour >= 16 && hour < 19) return {
    label: "夕方", sky: "#382e40", park: "#485e48", water: "#365779", bank: "#d69e89",
    street: "#726071", avenue: "#c88c6c", low: "#856465", high: "#eab183",
    sun: "#ffb67e", azimuth: 265, polar: 75, strength: 0.54, lamps: true,
  };
  return {
    label: "夜", sky: "#091523", park: "#153f38", water: "#103a60", bank: "#327598",
    street: "#344355", avenue: "#ae8660", low: "#263b52", high: "#657fa2",
    sun: "#aecfff", azimuth: 330, polar: 45, strength: 0.31, lamps: true,
  };
}

type Palette = ReturnType<typeof cityLighting>;

export function cityLight(p: Palette): LightSpecification {
  return { anchor: "map", position: [1.15, p.azimuth, p.polar], color: p.sun, intensity: p.strength };
}

export function cityLayers(p: Palette): LayerSpecification[] {
  return [
    { id: "background", type: "background", paint: { "background-color": p.sky } },
    { id: "city-parks", type: "fill", source: "city", filter: ["==", ["get", "kind"], "park"],
      paint: { "fill-color": p.park } },
    { id: "city-water", type: "fill", source: "city", filter: ["==", ["get", "kind"], "water"],
      paint: { "fill-color": p.water, "fill-outline-color": p.bank } },
    { id: "city-channels", type: "line", source: "city", filter: ["==", ["get", "kind"], "channel"],
      paint: { "line-color": p.water, "line-width": ["interpolate", ["linear"], ["zoom"], 13, 1.5, 17, 8] } },
    { id: "city-roads", type: "line", source: "city", filter: ["has", "major"], paint: {
      "line-color": ["case", ["get", "major"], p.avenue, p.street],
      "line-width": ["interpolate", ["linear"], ["zoom"], 13, 0.7, 16, ["case", ["get", "major"], 6, 2], 19, 16],
    } },
    { id: "city-buildings", type: "fill-extrusion", source: "city", filter: ["has", "h"], paint: {
      "fill-extrusion-color": ["interpolate", ["linear"], ["get", "h"], 0, p.low, 32, p.high],
      "fill-extrusion-height": ["get", "h"], "fill-extrusion-opacity": 0.85,
    } },
  ];
}

// Reuse the style's sources, overlays, camera and running animation.
export function updateLighting(map: Pick<CityMap, "setLight" | "setPaintProperty">, palette: Palette) {
  map.setLight(cityLight(palette));
  for (const layer of cityLayers(palette)) {
    for (const [property, value] of Object.entries(layer.paint ?? {})) {
      if (property === "background-color" || property === "fill-color" || property === "fill-outline-color" ||
          property === "line-color" || property === "fill-extrusion-color") {
        map.setPaintProperty(layer.id, property, value);
      }
    }
  }
}
