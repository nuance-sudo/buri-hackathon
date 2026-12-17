import { ageLabels, sexLabels } from "./attributes.js";
import { dimensions } from "./attribute-study.js";
import type { Result } from "./attribute-study.js";

const labels = { age: ageLabels, sex: sexLabels };
const ratio = (a: number, b: number) => b ? a / b : null;

function score() {
  const errors: Record<string, number> = {};
  let slots = 0, observed = 0, predicted = 0, count = 0, actual = 0;
  return {
    add(value: number | null, forecasts: Record<string, number | null>) {
      if (!slots) for (const name of Object.keys(forecasts)) errors[name] = 0;
      slots++;
      if (value !== null) observed++;
      if (Object.values(forecasts).some(v => v === null)) return;
      predicted++;
      if (value === null) return;
      count++;
      actual += value;
      for (const [name, estimate] of Object.entries(forecasts)) {
        errors[name] += Math.abs(estimate! - value);
      }
    },
    result() {
      const metrics = Object.fromEntries(Object.entries(errors).map(([name, error]) =>
        [name, { mae: ratio(error, count), wape: ratio(error, actual) }]));
      return { slots, observed, predicted, count, actual: count ? actual : null, coverage: ratio(count, slots),
        observedCoverage: ratio(count, observed), metrics };
    },
  };
}

function quality() {
  const status: Record<string, number> = {};
  let observations = 0, total = 0, classified = 0;
  let predictions = 0, predictedTotal = 0, predictedClassified = 0;
  return {
    add(row: Result, dimension: typeof dimensions[number]) {
      const day = row.actual[dimension];
      status[day.status] = (status[day.status] ?? 0) + 1;
      if (day.classified !== null && day.total !== null) {
        observations++;
        total += day.total;
        classified += day.classified;
      }
      const group = row.forecast[dimension].predicted;
      if (group && row.forecast.plain !== null) {
        predictions++;
        predictedTotal += row.forecast.plain;
        predictedClassified += group.reduce((a, b) => a + b, 0);
      }
    },
    result: () => ({
      status, observations, total: observations ? total : null, classified: observations ? classified : null,
      rate: ratio(classified, total), gap: observations ? total - classified : null,
      predictions, predictedTotal: predictions ? predictedTotal : null,
      predictedClassified: predictions ? predictedClassified : null,
      predictedGap: predictions ? predictedTotal - predictedClassified : null,
    }),
  };
}

export function report() {
  const scores = new Map<string, ReturnType<typeof score>>();
  const checks = new Map<string, ReturnType<typeof quality>>();
  function bucket(key: string) {
    if (!scores.has(key)) scores.set(key, score());
    return scores.get(key)!;
  }
  function record(row: Result) {
    const { actual, forecast, hour, location } = row;
    const slices = ["all", "site/" + location, "hour/" + hour, "site-hour/" + location + "/" + hour];
    const totals = { plain: forecast.plain, withAttributes: forecast.withAttributes };
    for (const slice of [...slices, forecast.used ? "extended" : "fallback"]) {
      bucket(slice + "/total").add(actual.total, totals);
    }
    for (const dim of dimensions) {
      const day = actual[dim];
      const { previous, mean, predicted } = forecast[dim];
      for (const slice of slices) {
        const key = slice + "/" + dim;
        if (!checks.has(key)) checks.set(key, quality());
        checks.get(key)!.add(row, dim);
      }
      labels[dim].forEach((label, i) => {
        const value = day.counts?.[i] ?? null;
        const methods = { previous: previous?.[i] ?? null, mean: mean?.[i] ?? null, predicted: predicted?.[i] ?? null };
        const series = dim + "/" + label;
        for (const slice of slices) bucket(slice + "/" + series).add(value, methods);
        bucket("all/" + dim).add(value, methods);
        // Report the candidate's reach separately, including weeks without a prior-week baseline.
        bucket("candidate/" + dim).add(value, { mean: methods.mean, predicted: methods.predicted });
        if (value !== null) {
          bucket((value === 0 ? "zero/" : value < 5 ? "small/" : "large/") + dim).add(value, methods);
          if (day.coverage !== null) {
            bucket((day.coverage < 0.9 ? "low/" : "high/") + dim).add(value, methods);
          }
        }
      });
    }
  }
  return {
    record,
    result: () => ({
      scores: Object.fromEntries([...scores].map(([key, value]) => [key, value.result()])),
      quality: Object.fromEntries([...checks].map(([key, value]) => [key, value.result()])),
    }),
  };
}
