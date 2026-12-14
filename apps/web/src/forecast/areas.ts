import type { ForecastSite } from "../../../../src/contracts/forecast.js";
import { areaName } from "../pulse/analysis.js";

export interface ForecastTarget {
  areaId: string;
  locationId?: string;
  name: string;
  predictions: (number | null)[];
  observations: (number | null)[] | null;
  coverage?: string[];
}

export function forecastAreas(
  sites: readonly { locationId: string; areaId: string }[],
  rows: readonly ForecastSite[],
): ForecastTarget[] {
  const byArea = new Map<string, string[]>();
  for (const site of sites) {
    const ids = byArea.get(site.areaId);
    if (ids) ids.push(site.locationId);
    else byArea.set(site.areaId, [site.locationId]);
  }
  const rowById = new Map(rows.map(row => [row.locationId, row]));
  return [...byArea].map(([area, ids]) => {
    const members = ids.map(id => rowById.get(id));
    const predictions: (number | null)[] = [];
    const observations: (number | null)[] = [];
    const coverage: string[] = [];
    for (let hour = 0; hour < 24; hour++) {
      let predicted = 0, observed = 0, paired = 0;
      let forecastOnly = 0, actualOnly = 0, forecasts = 0, actuals = 0;
      for (const row of members) {
        const p = row?.predictions.latest?.[hour];
        const o = row?.observations?.[hour];
        if (p != null && o != null) {
          predicted += p;
          observed += o;
          paired++;
        } else if (p != null) {
          forecastOnly += p;
          forecasts++;
        } else if (o != null) {
          actualOnly += o;
          actuals++;
        }
      }
      // Compare the same cameras. Without a match keep the forecast, or just the actual if no forecast exists.
      predictions.push(paired ? predicted : forecasts ? forecastOnly : null);
      observations.push(paired ? observed : !forecasts && actuals ? actualOnly : null);
      coverage.push(`${paired || forecasts || actuals}/${ids.length}地点`);
    }
    return {
      areaId: area,
      name: area === "1" ? "駅前エリア" : areaName(area),
      predictions, coverage,
      observations: members.some(row => row?.observations != null) ? observations : null,
    };
  });
}
