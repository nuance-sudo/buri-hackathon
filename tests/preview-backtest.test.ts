import { expect, it, vi } from "vitest";
import { previewBacktest } from "../src/api/preview-backtest.js";
import type { AnalyticsResult, Location } from "../src/contracts/models.js";
import type { PedestrianCount } from "../src/contracts/models.js";

const now = () => new Date("2026-12-14T13:00:00Z");
const row = (observedDateJst: string, hourJst: number, passingCount: number, qualityFlag = "ok") =>
  ({ locationId: "01", observedDateJst, hourJst, passingCount, qualityFlag }) as PedestrianCount;
const response = <T>(items: T[]): AnalyticsResult<T> => ({
  items, dataClassification: "synthetic_fixture", timezone: "Asia/Tokyo", crs: "EPSG:4326", provenance: [], notes: [],
});
const reader = (getPedestrianCounts: () => Promise<AnalyticsResult<PedestrianCount>>) => ({
  listLocations: async () => response(["01", "02"].map(locationId => ({ locationId }) as Location)),
  getPedestrianCounts,
});
const result = {
  metadata: { model: "amazon/chronos-3-small", revision: "test" },
  predictions: { "01": Array.from({ length: 48 }, (_, i) => i), "02": Array(48).fill(null) },
};

it("uses only D-29 through D-2 and reads actuals after inference without publishing", async () => {
  const counts = vi.fn()
    .mockResolvedValueOnce({ items: [row("2026-11-07", 0, 0), row("2026-12-04", 23, 2)] })
    .mockResolvedValueOnce({ items: [row("2026-12-06", 0, 0), row("2026-12-06", 1, 0, "all_zero_unannotated"),
      row("2026-12-06", 2, 17, "device_outage_notice"), row("2026-12-06", 23, 12)] });
  const predict = vi.fn(() => result);
  const [day] = await previewBacktest(reader(counts), "2026-12-06", "2026-12-06", predict, now);
  expect(counts.mock.calls).toEqual([
    [{ dateFrom: "2026-11-07", dateTo: "2026-12-04" }],
    [{ dateFrom: "2026-12-06", dateTo: "2026-12-06" }],
  ]);
  expect(predict.mock.invocationCallOrder[0]).toBeLessThan(counts.mock.invocationCallOrder[1]);
  expect(predict).toHaveBeenCalledWith({ horizon: 48,
    contexts: { "01": [0, ...Array(670).fill(null), 2], "02": Array(672).fill(null) } });
  expect(day).toMatchObject({ recalculated: true, publishedAs: "backtest", primary: "chronos_small" });
  expect(day.models[0].issuedAt).toBe("2026-12-14T22:00:00.000000+09:00");
  expect(day.sites[0].predictions.latest).toEqual(result.predictions["01"].slice(24));
  expect(day.sites[0].observations).toEqual([0, ...Array(22).fill(null), 12]);
  expect(day.sites[1].observations).toBeNull();
});

it("refuses unfinished days, duplicate slots, and observations from beyond the history window", async () => {
  const day = "2026-12-06";
  const run = (items: PedestrianCount[]) => previewBacktest(reader(async () => response(items)), day, day, () => result, now);
  await expect(previewBacktest(reader(vi.fn()), day, "2026-12-14", () => result, now)).rejects.toThrow("completed");
  const item = row("2026-12-04", 0, 0);
  await expect(run([item, item])).rejects.toThrow("grid");
  await expect(run([row("2026-12-05", 0, 1)])).rejects.toThrow("grid");
  await expect(run([row(day, 0, 1)])).rejects.toThrow("grid");
});
