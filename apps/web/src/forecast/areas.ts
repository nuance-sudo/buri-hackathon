import type { ForecastSite } from "../../../../src/contracts/forecast.js";

export type ForecastAreaLayer = "predicted" | "observed" | "error";
export interface ForecastAreaSeries {
  area: string;
  total: number;
  values: (number | null)[];
  valid: number[];
  pending: boolean;
}

const HOURS = 24;

function slotValue(row: ForecastSite | undefined, layer: ForecastAreaLayer, hour: number): number | null {
  if (!row) return null;
  const pred = row.predictions.latest?.[hour] ?? null;
  if (layer === "predicted") return pred;
  const obs = row.observations?.[hour] ?? null;
  if (layer === "observed") return obs;
  return pred !== null && obs !== null ? pred - obs : null;
}

export function forecastAreas(
  sites: readonly { locationId: string; areaId: string }[],
  rows: readonly ForecastSite[],
  layer: ForecastAreaLayer,
): ForecastAreaSeries[] {
  const byArea = new Map<string, string[]>();
  for (const site of sites) {
    const ids = byArea.get(site.areaId);
    if (ids) ids.push(site.locationId);
    else byArea.set(site.areaId, [site.locationId]);
  }
  const rowById = new Map<string, ForecastSite>(rows.map((row) => [row.locationId, row]));
  return [...byArea].map(([area, ids]) => {
    const values = new Array<number | null>(HOURS).fill(null);
    const valid = new Array<number>(HOURS).fill(0);
    let hasObservations = false;
    for (const id of ids) {
      const row = rowById.get(id);
      if (row?.observations != null) hasObservations = true;
      for (let hour = 0; hour < HOURS; hour++) {
        const value = slotValue(row, layer, hour);
        if (value === null) continue;
        values[hour] = (values[hour] ?? 0) + value;
        valid[hour]++;
      }
    }
    return { area, total: ids.length, values, valid, pending: layer !== "predicted" && !hasObservations };
  });
}
