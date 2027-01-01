import type { PedestrianMapRow } from "../../../../src/contracts/models.js";
import type { ForecastDay, ForecastModel } from "../../../../src/contracts/forecast.js";

interface ScoreMetrics {
  mae: number | null;
  wape: number | null;
}

interface BacktestComparisonRow {
  day: string;
  hasRain: boolean;
  count: number;
  unadjusted: ScoreMetrics;
  adjusted: ScoreMetrics;
}

export function isBacktestDay(day: ForecastDay): boolean {
  return day.recalculated === true && day.publishedAs === "backtest";
}

function hasFullSeries(day: ForecastDay, id: string): boolean {
  return day.sites.length > 0 && day.sites.every(site => {
    const series = site.predictions[id];
    return Array.isArray(series) && series.length === 24;
  });
}

export function hasBacktestComparison(day: ForecastDay): boolean {
  return isBacktestDay(day)
    && day.primary === "chronos_small"
    && day.models.some(model => model.id === "latest")
    && day.models.some(model => model.id === "unadjusted")
    && hasFullSeries(day, "latest")
    && hasFullSeries(day, "unadjusted");
}

function scoreModels(day: ForecastDay, models: ForecastModel[]) {
  const sums = models.map(() => 0);
  let observedTotal = 0;
  let count = 0;
  if (models.length) {
    for (const site of day.sites) {
      site.observations?.forEach((value, hour) => {
        if (hour < 5 || value === null || !models.every(model => site.predictions[model.id]?.[hour] != null)) return;
        observedTotal += value;
        count++;
        models.forEach((model, i) => { sums[i] += Math.abs(site.predictions[model.id][hour]! - value); });
      });
    }
  }
  return {
    count,
    observedTotal,
    rows: models.map((model, i) => ({
      model,
      errorSum: sums[i],
      mae: count ? sums[i] / count : null,
      wape: observedTotal ? sums[i] / observedTotal : null,
    })),
  };
}

function comparisonModels(day: ForecastDay): [ForecastModel, ForecastModel] | null {
  if (!hasBacktestComparison(day)) return null;
  const latest = day.models.find(model => model.id === "latest");
  const unadjusted = day.models.find(model => model.id === "unadjusted");
  return latest && unadjusted ? [latest, unadjusted] : null;
}

// Compare the same observed slots, excluding overnight hours and intraday updates.
// Backtest days are recalculated after the target date, so score their latest series
// (and unadjusted baseline when a weather-adjusted backtest pair is present).
export function commonScores(day: ForecastDay) {
  const pair = comparisonModels(day);
  const models = pair
    ?? (isBacktestDay(day)
      ? day.models.filter(model => model.id === "latest").slice(0, 1)
      : day.models.filter(model => model.issuedAt.slice(0, 10) < day.day));
  const { count, rows } = scoreModels(day, models);
  return {
    count,
    rows: rows.map(({ model, mae, wape }) => ({ model, mae, wape })),
  };
}

export function dailyScoreHistory(day: ForecastDay, days: ForecastDay[]) {
  const backtest = isBacktestDay(day);
  const comparison = hasBacktestComparison(day);
  return days.flatMap(entry => {
    if (isBacktestDay(entry) !== backtest || hasBacktestComparison(entry) !== comparison) return [];
    const { rows, count } = commonScores(entry);
    return count && rows.length ? [{ ...rows[0], day: entry.day, primary: entry.primary, count }] : [];
  });
}

export function backtestComparison(day: ForecastDay, days: ForecastDay[]) {
  if (!hasBacktestComparison(day)) return null;
  let totalCount = 0;
  let totalObserved = 0;
  let totalAdjustedError = 0;
  let totalUnadjustedError = 0;
  const rows: BacktestComparisonRow[] = [];

  for (const entry of days) {
    const pair = comparisonModels(entry);
    if (!pair) continue;
    const scored = scoreModels(entry, pair);
    if (!scored.count) continue;
    const [adjustedRow, unadjustedRow] = scored.rows;
    totalCount += scored.count;
    totalObserved += scored.observedTotal;
    totalAdjustedError += adjustedRow.errorSum;
    totalUnadjustedError += unadjustedRow.errorSum;
    rows.push({
      day: entry.day,
      hasRain: entry.rain?.slice(5).some(value => value != null) ?? false,
      count: scored.count,
      unadjusted: { mae: unadjustedRow.mae, wape: unadjustedRow.wape },
      adjusted: { mae: adjustedRow.mae, wape: adjustedRow.wape },
    });
  }

  return {
    dayCount: rows.length,
    count: totalCount,
    unadjusted: {
      mae: totalCount ? totalUnadjustedError / totalCount : null,
      wape: totalObserved ? totalUnadjustedError / totalObserved : null,
    },
    adjusted: {
      mae: totalCount ? totalAdjustedError / totalCount : null,
      wape: totalObserved ? totalAdjustedError / totalObserved : null,
    },
    days: rows,
  };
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
    if (!day || typeof day.day !== "string" || !cpuModels.has(day.primary) || day.recalculated ||
        !Array.isArray(day.models) || !Array.isArray(day.sites)) return [];
    const publishedAs: string = day.publishedAs ?? "";
    if (publishedAs !== day.primary && !adjustedKinds.has(publishedAs)) return [];
    const model = day.models.find(m => m?.id === "latest");
    if (!model || day.sites.some(site => {
      const series = site?.predictions?.latest;
      return !Array.isArray(series) || series.length !== 24 ||
        series.some(value => value !== null && !Number.isFinite(value));
    })) return [];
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
    const latest = day.models.find(m => m.id === "latest");
    if (!latest || !hasFullSeries(day, "latest")) return [];
    const pair = comparisonModels(day);
    seen.add(day.day);
    return [{
      ...day,
      models: pair ?? [latest],
      sites: day.sites.map(site => ({
        ...site,
        predictions: Object.fromEntries((pair ?? [latest]).map(m => [m.id, site.predictions[m.id]])),
      })),
    }];
  });
  return [...published, ...backtests].sort((a, b) => b.day.localeCompare(a.day));
}

// Show already available camera readings while the daily evaluation ledger catches up.
// Do not mutate the ledger or use these provisional observations to score a publication.
export function withCameraReadings(day: ForecastDay, counts: readonly PedestrianMapRow[]): ForecastDay {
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
