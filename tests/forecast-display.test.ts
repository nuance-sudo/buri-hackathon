import { expect, it } from "vitest";
import { adjustedBaseDays, commonScores } from "../apps/web/src/forecast/analysis.js";
import type { ForecastDay } from "../src/contracts/forecast.js";

const day: ForecastDay = {
  day: "2026-12-14", primary: "chronos_base",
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

it("shows only adjusted Base, never silently substituting Mini, raw Base or a comparison", () => {
  const adjusted = { ...day, publishedAs: "outlook" };
  const mini = { ...adjusted, primary: "chronos_mini" as const };
  const result = adjustedBaseDays([day, mini, adjusted]);
  expect(result).toHaveLength(1);
  expect(result[0].models.map(model => model.id)).toEqual(["latest"]);
  expect(Object.keys(result[0].sites[0].predictions)).toEqual(["latest"]);
  const replay = adjustedBaseDays([{
    ...mini, models: [...mini.models, { ...mini.models[0], id: "base_replay" }],
    sites: mini.sites.map(row => ({ ...row, predictions: { ...row.predictions, base_replay: Array(24).fill(15) } })),
  }]);
  expect(replay[0].recalculated).toBe(true);
  expect(replay[0].sites[0].predictions.latest[12]).toBe(15);
});
