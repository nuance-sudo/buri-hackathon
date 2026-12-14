import type { PedestrianCount } from "../../../../src/contracts/models.js";
import type { ForecastDay } from "../../../../src/contracts/forecast.js";

export function isBacktestDay(day: ForecastDay): boolean {
  return day.recalculated === true && day.publishedAs === "backtest";
}

// Compare the same observed slots, excluding overnight hours and intraday updates.
// Backtest days are recalculated after the target date, so score only their latest series.
export function commonScores(day: ForecastDay) {
  const models = isBacktestDay(day)
    ? day.models.filter(model => model.id === "latest").slice(0, 1)
    : day.models.filter(model => model.issuedAt.slice(0, 10) < day.day);
  const sums = models.map(() => 0);
  let total = 0;
  let count = 0;
  if (models.length) {
    for (const site of day.sites) {
      site.observations?.forEach((value, hour) => {
        if (hour < 5 || value === null || !models.every(model => site.predictions[model.id]?.[hour] != null)) return;
        total += value;
        count++;
        models.forEach((model, i) => { sums[i] += Math.abs(site.predictions[model.id][hour]! - value); });
      });
    }
  }
  return { count, rows: models.map((model, i) => ({
    model, mae: count ? sums[i] / count : null, wape: total ? sums[i] / total : null,
  })) };
}

export function dailyScoreHistory(day: ForecastDay, days: ForecastDay[]) {
  const backtest = isBacktestDay(day);
  return days.flatMap(entry => {
    if (isBacktestDay(entry) !== backtest) return [];
    const { rows, count } = commonScores(entry);
    return count && rows.length ? [{ ...rows[0], day: entry.day, primary: entry.primary, count }] : [];
  });
}

const cpuModels = new Map<string, { full: string; short: string }>([
  ["chronos_small", { full: "Chronos-3 Small", short: "Small" }],
  ["chronos_mini", { full: "Chronos-3 Mini", short: "Mini" }],
]);
const adjustedKinds = new Set<string>(["weather", "outlook", "chronos_event"]);

export function forecastModelName(primary: ForecastDay["primary"]): string {
  return cpuModels.get(primary)?.full ?? (primary === "chronos_base" ? "Chronos-3 Base" : primary);
}

export function forecastModelShortName(primary: ForecastDay["primary"]): string {
  return cpuModels.get(primary)?.short ?? (primary === "chronos_base" ? "Base" : primary);
}

/** Keep the published ledger intact. Only published Chronos-3 CPU (Small / Mini) latest series reach the map and scores. */
export function publishedCpuDays(days: ForecastDay[]): ForecastDay[] {
  return days.flatMap((day): ForecastDay[] => {
    if (!cpuModels.has(day.primary) || day.recalculated) return [];
    const publishedAs: string = day.publishedAs ?? "";
    if (publishedAs !== day.primary && !adjustedKinds.has(publishedAs)) return [];
    const model = day.models.find(m => m.id === "latest");
    if (!model || day.sites.some(site => site.predictions.latest?.length !== 24)) return [];
    return [{
      ...day, models: [model],
      sites: day.sites.map(site => ({ ...site, predictions: { latest: site.predictions.latest } })),
    }];
  }).sort((a, b) => b.day.localeCompare(a.day));
}

/** Combine published CPU days with eligible Chronos-3 Small backtest days, prioritizing published days on duplicates. */
export function displayForecastDays(days: ForecastDay[]): ForecastDay[] {
  const published = publishedCpuDays(days);
  const seen = new Set(published.map(day => day.day));
  const backtests = days.flatMap((day): ForecastDay[] => {
    if (!isBacktestDay(day) || day.primary !== "chronos_small" || seen.has(day.day)) return [];
    const model = day.models.find(m => m.id === "latest");
    if (!model || !day.sites.length || day.sites.some(site => site.predictions.latest?.length !== 24)) return [];
    seen.add(day.day);
    return [{
      ...day, models: [model],
      sites: day.sites.map(site => ({ ...site, predictions: { latest: site.predictions.latest } })),
    }];
  });
  return [...published, ...backtests].sort((a, b) => b.day.localeCompare(a.day));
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
