import { expect, it } from "vitest";
import { commonScores, forecastModelName, forecastModelShortName, publishedCpuDays } from "../apps/web/src/forecast/analysis.js";
import type { ForecastDay } from "../src/contracts/forecast.js";

const day: ForecastDay = {
  day: "2026-12-14", primary: "chronos_mini",
  models: ["latest", "prior_week", "afternoon_route"].map((id, i) => ({
    id, label: id, version: "test", issuedAt: i === 2 ? "2026-12-14T12:10:00+09:00" : "2026-12-13T21:10:00+09:00",
  })),
  sites: [{
    locationId: "01", observations: Array(24).fill(10),
    predictions: { latest: Array(24).fill(12), prior_week: Array(24).fill(9), afternoon_route: Array(24).fill(null) },
  }],
};
it("compares only the same observed core hours, excluding intraday forecasts", () => {
  const input = structuredClone(day);
  input.sites[0].predictions.prior_week[12] = null;
  input.sites[0].observations![7] = null;
  input.sites[0].predictions.latest[12] = 999;
  const scores = commonScores(input);
  expect(scores.count).toBe(17);
  expect(scores.rows.map(r => [r.mae, r.wape])).toEqual([[2, 0.2], [1, 0.1]]);
});
it("keeps a measured zero and leaves WAPE undefined when the total is zero", () => {
  const input = structuredClone(day);
  input.sites[0].observations!.fill(0);
  expect(commonScores(input).rows[0]).toMatchObject({ mae: 12, wape: null });
  input.sites[0].observations = null;
  expect(commonScores(input).rows[0]).toMatchObject({ mae: null, wape: null });
});

it("uses only published Chronos-3 Small and Mini latest (adjusted or initial) and ignores Base comparisons, replay, mismatched editions and recalculated days", () => {
  const makeDay = (
    date: string,
    previous: string,
    primary: ForecastDay["primary"],
    publishedAs?: ForecastDay["publishedAs"],
  ): ForecastDay => ({
    day: date,
    primary,
    ...(publishedAs ? { publishedAs } : {}),
    models: [
      { id: "latest", label: "発行版", version: "test", issuedAt: `${previous}T21:10:00+09:00` },
      { id: "prior_week", label: "prior_week", version: "test", issuedAt: `${previous}T21:10:00+09:00` },
      { id: "afternoon_route", label: "afternoon_route", version: "test", issuedAt: `${date}T12:10:00+09:00` },
    ],
    sites: [{
      locationId: "01", observations: Array(24).fill(10),
      predictions: { latest: Array(24).fill(12), prior_week: Array(24).fill(9), afternoon_route: Array(24).fill(null) },
    }],
  });

  const adjustedSmallBase = makeDay("2026-12-17", "2026-12-16", "chronos_small", "outlook");
  const adjustedSmall: ForecastDay = {
    ...adjustedSmallBase,
    models: [
      ...adjustedSmallBase.models,
      { id: "chronos_base", label: "Chronos-3 Base", version: "base-test", issuedAt: "2026-12-16T21:10:00+09:00" },
      { id: "base_replay", label: "Chronos-3 Base", version: "replay-test", issuedAt: "2026-12-16T21:10:00+09:00" },
      { id: "chronos_mini", label: "Chronos-3 Mini", version: "mini-cmp", issuedAt: "2026-12-16T21:10:00+09:00" },
    ],
    sites: adjustedSmallBase.sites.map(row => ({
      ...row,
      predictions: {
        ...row.predictions,
        latest: Array(24).fill(12),
        chronos_base: Array(24).fill(99),
        base_replay: Array(24).fill(55),
        chronos_mini: Array(24).fill(14),
      },
    })),
  };
  const initialSmall = makeDay("2026-12-16", "2026-12-15", "chronos_small", "chronos_small");
  const adjustedMini = makeDay("2026-12-15", "2026-12-14", "chronos_mini", "weather");
  const eventMini = makeDay("2026-12-14", "2026-12-13", "chronos_mini", "chronos_event");
  const initialMini = makeDay("2026-12-13", "2026-12-12", "chronos_mini", "chronos_mini");
  const mismatchedSmall = makeDay("2026-12-12", "2026-12-11", "chronos_small", "chronos_mini");
  const mismatchedMini = makeDay("2026-12-11", "2026-12-10", "chronos_mini", "chronos_small");
  const pastBaseBase = makeDay("2026-12-10", "2026-12-09", "chronos_base", "outlook");
  const pastBase: ForecastDay = {
    ...pastBaseBase,
    models: [
      ...pastBaseBase.models,
      { id: "chronos_mini", label: "Chronos-3 Mini", version: "mini-cmp", issuedAt: "2026-12-09T21:10:00+09:00" },
      { id: "chronos_small", label: "Chronos-3 Small", version: "small-cmp", issuedAt: "2026-12-09T21:10:00+09:00" },
    ],
    sites: pastBaseBase.sites.map(row => ({
      ...row,
      predictions: {
        ...row.predictions,
        chronos_mini: Array(24).fill(14),
        chronos_small: Array(24).fill(13),
      },
    })),
  };
  const replayOnlySmall: ForecastDay = {
    ...initialSmall, day: "2026-12-09",
    models: [{ id: "base_replay", label: "Chronos-3 Base", version: "replay-test", issuedAt: "2026-12-08T21:10:00+09:00" }],
    sites: initialSmall.sites.map(row => ({ ...row, predictions: { base_replay: Array(24).fill(15) } })),
  };
  const recalculatedSmall: ForecastDay = { ...initialSmall, day: "2026-12-08", recalculated: true };
  const recalculatedMini: ForecastDay = { ...initialMini, day: "2026-12-07", recalculated: true };

  const result = publishedCpuDays([
    day, pastBase, replayOnlySmall, recalculatedSmall, recalculatedMini,
    mismatchedSmall, mismatchedMini, initialMini, eventMini, adjustedMini, initialSmall, adjustedSmall,
  ]);
  expect(result.map(entry => [entry.day, entry.primary, entry.publishedAs])).toEqual([
    ["2026-12-17", "chronos_small", "outlook"],
    ["2026-12-16", "chronos_small", "chronos_small"],
    ["2026-12-15", "chronos_mini", "weather"],
    ["2026-12-14", "chronos_mini", "chronos_event"],
    ["2026-12-13", "chronos_mini", "chronos_mini"],
  ]);
  for (const entry of result) {
    expect(entry.models.map(model => model.id)).toEqual(["latest"]);
    expect(Object.keys(entry.sites[0].predictions)).toEqual(["latest"]);
  }
  expect(result[0].sites[0].predictions.latest[12]).toBe(12);
  expect(commonScores(result[0]).rows).toHaveLength(1);
  expect(commonScores(result[0]).rows[0]).toMatchObject({ mae: 2, wape: 0.2 });
  expect(commonScores(result[4]).rows).toHaveLength(1);
  expect(commonScores(result[4]).rows[0]).toMatchObject({ mae: 2, wape: 0.2 });
});

it("formats full and short model labels by primary model", () => {
  expect(forecastModelName("chronos_small")).toBe("Chronos-3 Small");
  expect(forecastModelShortName("chronos_small")).toBe("Small");
  expect(forecastModelName("chronos_mini")).toBe("Chronos-3 Mini");
  expect(forecastModelShortName("chronos_mini")).toBe("Mini");
});
