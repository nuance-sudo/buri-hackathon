import type { PedestrianCount } from "../../../../src/contracts/models.js";
import type { ForecastDay } from "../../../../src/contracts/forecast.js";

// Compare the same observed slots, excluding overnight hours and intraday updates.
export function commonScores(day: ForecastDay) {
  const models = day.models.filter(model => model.issuedAt.slice(0, 10) < day.day);
  const sums = models.map(() => 0);
  let total = 0;
  let count = 0;
  for (const site of day.sites) {
    site.observations?.forEach((value, hour) => {
      if (hour < 5 || value === null || !models.every(model => site.predictions[model.id]?.[hour] != null)) return;
      total += value;
      count++;
      models.forEach((model, i) => { sums[i] += Math.abs(site.predictions[model.id][hour]! - value); });
    });
  }
  return { count, rows: models.map((model, i) => ({
    model, mae: count ? sums[i] / count : null, wape: total ? sums[i] / total : null,
  })) };
}

/** Keep the published ledger intact. Only the adjusted Base series reaches the map and scores. */
export function adjustedBaseDays(days: ForecastDay[]): ForecastDay[] {
  return days.flatMap((day): ForecastDay[] => {
    const recalculated = day.primary !== "chronos_base";
    if (!["weather", "outlook", "chronos_event"].includes(day.publishedAs ?? "")) return [];
    const model = day.models.find(m => m.id === (recalculated ? "base_replay" : "latest"));
    if (!model || day.sites.some(site => site.predictions[model.id]?.length !== 24)) return [];
    return [{
      ...day, primary: "chronos_base", recalculated, models: [{ ...model, id: "latest" }],
      sites: day.sites.map(site => ({ ...site, predictions: { latest: site.predictions[model.id] } })),
    }];
  }).sort((a, b) => b.day.localeCompare(a.day));
}

// Show already available camera readings while the daily evaluation ledger catches up.
// Do not mutate the ledger or use these provisional observations to score a publication.
export function withCameraReadings(day: ForecastDay, counts: readonly PedestrianCount[]): ForecastDay {
  const series = new Map<string, (number | null)[]>();
  for (const row of counts) {
    if (row.observedDateJst !== day.day || row.qualityFlag === "missing_source_file") continue;
    const values = series.get(row.locationId) ?? Array<number | null>(24).fill(null);
    values[row.hourJst] = row.passingCount;
    series.set(row.locationId, values);
  }
  return { ...day, sites: day.sites.map(site => ({
    ...site, observations: site.observations ?? series.get(site.locationId) ?? null,
  })) };
}
