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
  it("matches the same cameras for both curves before summing, keeping zero and decimals", () => {
    const result = forecastAreas(sites, rows);
    expect(result.map(area => area.areaId)).toEqual(["B", "A", "C"]);
    expect(result[0]?.predictions.slice(0, 6)).toEqual([0, 1.25, 10, 5, 7, null]);
    expect(result[0]?.observations?.slice(0, 6)).toEqual([0, 0.5, 15, null, null, null]);
    expect(result[0]?.coverage?.slice(0, 6)).toEqual([...Array(5).fill("1/3地点"), "0/3地点"]);
    expect(result[2]?.predictions.slice(0, 3)).toEqual([2, 5, 13]);
    expect(result[2]?.observations?.slice(0, 3)).toEqual([9, 0, 15]);
    expect(result[2]?.coverage?.slice(0, 3)).toEqual(["2/2地点", "1/2地点", "2/2地点"]);
  });

  it("shows forecasts alone while waiting for readings and distinguishes arrived gaps", () => {
    const result = forecastAreas(sites, rows);
    expect(result[1]?.observations).toBeNull();
    expect(result[1]?.predictions).toEqual(h({ 0: 3 }));
    expect(result[1]?.coverage?.[0]).toBe("1/2地点");
    const onlyNull: ForecastSite[] = [{ locationId: "a1", predictions: { latest: h() }, observations: h() }];
    expect(forecastAreas(sites, onlyNull)[1]?.observations).toEqual(h());
    expect(forecastAreas([], rows)).toEqual([]);
  });

  it("keeps observations when the entire forecast is absent and labels the two areas", () => {
    const result = forecastAreas([{ locationId: "b1", areaId: "1" }, { locationId: "c1", areaId: "2" }], rows);
    expect(result.map(area => area.name)).toEqual(["駅前エリア", "総曲輪エリア"]);
    expect(result[0]?.predictions[4]).toBeNull();
    expect(result[0]?.observations?.[4]).toBe(8);
  });
});
