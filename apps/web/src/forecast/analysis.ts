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
