import { describe, expect, it } from "vitest";
import { forecastAreas } from "../apps/web/src/forecast/areas.js";
import type { ForecastSite } from "../src/contracts/forecast.js";

const h = (m: Record<number, number | null> = {}): (number | null)[] =>
  Array.from({ length: 24 }, (_, i) => m[i] ?? null);

const sites = [
  { locationId: "b1", areaId: "B" }, { locationId: "a1", areaId: "A" },
  { locationId: "b2", areaId: "B" }, { locationId: "b3", areaId: "B" },
  { locationId: "a2", areaId: "A" }, { locationId: "c1", areaId: "C" }, { locationId: "c2", areaId: "C" },
] as const;

const rows: ForecastSite[] = [
  { locationId: "b1", predictions: { latest: h({ 0: 0, 1: 1.25, 2: 10, 3: 5 }), alt: h({ 0: 99, 4: 99 }) }, observations: h({ 0: 0, 1: 0.5, 2: 15, 4: 8 }) },
  { locationId: "b2", predictions: { latest: h({ 0: 0, 1: 2.5, 2: 4, 4: 7 }) }, observations: null },
  { locationId: "a1", predictions: { latest: h({ 0: 3 }) }, observations: null },
  { locationId: "c1", predictions: { latest: h({ 0: 0, 1: 5, 2: 10 }) }, observations: h({ 0: 4, 1: 0, 2: 8 }) },
  { locationId: "c2", predictions: { latest: h({ 0: 2, 2: 3 }) }, observations: h({ 0: 5, 1: 1, 2: 7 }) },
  { locationId: "x1", predictions: { latest: h({ 0: 100, 1: 100 }) }, observations: h({ 0: 100, 1: 100 }) },
];

describe("forecastAreas", () => {
  it("aggregates predicted (latest only) in area order with zeros, decimals, missing/extra rows", () => {
    const res = forecastAreas(sites, rows, "predicted");
    expect(res.map((r) => [r.area, r.total, r.pending])).toEqual([["B", 3, false], ["A", 2, false], ["C", 2, false]]);
    expect(res[0]?.values.slice(0, 6)).toEqual([0, 3.75, 14, 5, 7, null]);
    expect(res[0]?.valid.slice(0, 6)).toEqual([2, 2, 2, 1, 1, 0]);
    expect(res[1]?.values.slice(0, 2)).toEqual([3, null]);
    expect(res[1]?.valid.slice(0, 2)).toEqual([1, 0]);
  });
  it("aggregates observed with zero valid, partial missing, and area-wide pending", () => {
    const res = forecastAreas(sites, rows, "observed");
    expect(res.map((r) => r.pending)).toEqual([false, true, false]);
    expect(res[0]?.values.slice(0, 6)).toEqual([0, 0.5, 15, null, 8, null]);
    expect(res[0]?.valid.slice(0, 6)).toEqual([1, 1, 1, 0, 1, 0]);
    expect(res[1]).toEqual({ area: "A", total: 2, values: h(), valid: Array(24).fill(0), pending: true });
  });
  it("aggregates paired error (predicted - observed) with signs, zeros, and unpaired exclusion", () => {
    const res = forecastAreas(sites, rows, "error");
    expect(res.map((r) => r.pending)).toEqual([false, true, false]);
    expect(res[0]?.values.slice(0, 6)).toEqual([0, 0.75, -5, null, null, null]);
    expect(res[0]?.valid.slice(0, 6)).toEqual([1, 1, 1, 0, 0, 0]);
    expect(res[2]?.values.slice(0, 4)).toEqual([-7, 5, -2, null]);
    expect(res[2]?.valid.slice(0, 4)).toEqual([2, 1, 2, 0]);
  });
  it("sets pending false when observations array arrived with all-null slots", () => {
    const onlyNull: ForecastSite[] = [{ locationId: "s1", predictions: { latest: h() }, observations: h() }];
    expect(forecastAreas([{ locationId: "s1", areaId: "Z" }], onlyNull, "observed")[0])
      .toEqual({ area: "Z", total: 1, values: h(), valid: Array(24).fill(0), pending: false });
    expect(forecastAreas([{ locationId: "s1", areaId: "Z" }], onlyNull, "error")[0]?.pending).toBe(false);
    expect(forecastAreas([], rows, "predicted")).toEqual([]);
  });
});
