import type { ExpressionSpecification, LayerSpecification, LineLayerSpecification } from "maplibre-gl";
import type { Location, TramNetwork } from "../../../../src/contracts/models.js";
import { densityColorHex, segmentFrequency } from "./analysis.js";

export const TRAM_SOURCES = ["tram-density", "tram-stops"] as const;
const freq: ExpressionSpecification = ["number", ["get", "freq"], 0];
const running: ExpressionSpecification = [">", freq, 0];
const lineLayout: LineLayerSpecification["layout"] = { "line-cap": "round", "line-join": "round" };
const color: ExpressionSpecification = ["string", ["get", "color"]];

export const tramLayers: LayerSpecification[] = [
  { id: "tram-density-suspended", type: "line", source: "tram-density", filter: ["!", running], paint: {
    "line-color": "#4c6270", "line-width": 1.4, "line-dasharray": [2, 3],
    "line-opacity": ["case", ["get", "missing"], .65, .92],
  } },
  { id: "tram-density-glow", type: "line", source: "tram-density", filter: running, layout: lineLayout, paint: {
    "line-color": color,
    "line-width": ["interpolate", ["linear"], freq, 1, 3, 4, 5.5, 14, 10, 24, 18, 31, 24],
    "line-blur": ["interpolate", ["linear"], freq, 1, 2, 14, 4, 31, 9],
    "line-opacity": ["interpolate", ["linear"], freq, 1, .18, 4, .26, 14, .38, 31, .62],
  } },
  { id: "tram-density-line", type: "line", source: "tram-density", filter: running, layout: lineLayout, paint: {
    "line-color": color, "line-width": ["interpolate", ["linear"], freq, 1, 1.5, 4, 2.2, 14, 3.5, 24, 6, 31, 7.5],
    "line-opacity": ["interpolate", ["linear"], freq, 1, .86, 8, 1],
  } },
  { id: "tram-density-core", type: "line", source: "tram-density", filter: [">=", freq, 16], layout: lineLayout, paint: {
    "line-color": "#f4ffff", "line-width": ["interpolate", ["linear"], freq, 16, .6, 20, 1.2, 31, 2.4],
    "line-opacity": ["interpolate", ["linear"], freq, 16, .72, 20, .94, 31, 1],
  } },
  { id: "tram-stops", type: "circle", source: "tram-stops", paint: {
    "circle-radius": ["interpolate", ["linear"], ["zoom"], 11, ["interpolate", ["linear"], freq, 0, 2, 31, 3.4],
      15, ["interpolate", ["linear"], freq, 0, 3, 31, 5.2]],
    "circle-color": color, "circle-opacity": ["case", ["get", "missing"], .22, running, 1, .62],
    "circle-stroke-width": 1.1,
    "circle-stroke-color": ["case", ["get", "missing"], "#95a6ad", "#263e4b"],
  } },
];

type Position = readonly [number, number];
type TramFeature = ReturnType<typeof line> | ReturnType<typeof stopPoint>;

const position = (site: Location): Position => [site.longitude, site.latitude];

function line(coordinates: readonly Position[], properties: object) {
  return { type: "Feature", geometry: { type: "LineString", coordinates }, properties };
}

function stopPoint(stop: Location, count: number | null) {
  return {
    type: "Feature", geometry: { type: "Point", coordinates: position(stop) },
    properties: { id: stop.locationId, freq: count, color: densityColorHex(count), missing: count === null },
  };
}

export function tramFeatures(network: TramNetwork | undefined, stops: readonly Location[],
  departures: ReadonlyMap<string, number | null> = new Map()): Record<typeof TRAM_SOURCES[number], TramFeature[]> {
  return {
    "tram-density": (network?.segments ?? []).map((segment) => {
      const count = segmentFrequency(segment, departures);
      return line(segment.coordinates, { freq: count, color: densityColorHex(count), missing: count === null });
    }),
    "tram-stops": stops.map((stop) => stopPoint(stop, departures.get(stop.locationId) ?? null)),
  };
}
