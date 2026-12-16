import { describe, expect, it } from "vitest";
import type { PedestrianCount } from "../src/contracts/models.js";
import { ageHours, compareAttributes, comparisonDates } from "../src/passages/attributes.js";

const day = "2026-06-13";
const [previous, earlier, third, fourth] = comparisonDates(day);

function row(date: string, overrides: Partial<PedestrianCount> = {}): PedestrianCount {
  return {
    locationId: "26", observedDateJst: date, hourJst: 11, observedAtJst: date + "T11:00:00+09:00", passingCount: 100,
    maleCount: 35, femaleCount: 45, age0Count: 0, age10Count: 0, age20Count: 0, age30Count: 20,
    age40Count: 0, age50Count: 0, age60Count: 30, age70PlusCount: 0,
    dwell30s1mCount: null, dwell1m5mCount: null, dwell5m15mCount: null, dwell15m30mCount: null, dwell30mPlusCount: null,
    dirEastCount: null, dirWestCount: null, dirSouthCount: null, dirNorthCount: null,
    elevatorUpCount: null, elevatorDownCount: null, stairsUpCount: null, stairsDownCount: null,
    isCoreObservationHour: true, qualityFlag: "ok", noticeText: null, sourceId: "fixture",
    datasetVersion: "test", fetchedAtJst: date + "T23:00:00+09:00", dataClassification: "synthetic_fixture",
    ...overrides,
  };
}

describe("pedestrian attributes", () => {
  it("keeps hourly map and comparison data aligned across cameras, missing groups and duplicate rows", () => {
    const rows = [row(day), row(previous), row(day, { hourJst: 12, age30Count: 0 }),
      row(day, { locationId: "06" }), row(day, { locationId: "07" }),
      row(day, { locationId: "x" }), row(day, { hourJst: 13 }), row(day, { hourJst: 13 }),
      row(day, { hourJst: 14, age30Count: 0, age60Count: 0 }), row(day, { locationId: "unknown" })];
    const map = ageHours(rows, day, ["26", "06", "07", "x"].map(locationId => ({
      locationId, supportsAttributes: locationId !== "x",
    })));
    expect(map.size).toBe(7);
    expect(map.get("26/11")).toEqual(compareAttributes(rows, "26", day, 11, 12, "age", true).current);
    expect(map.get("26/12")?.counts?.[3]).toBe(0);
    for (const id of ["06", "07", "x"]) expect(map.get(id + "/11")).toMatchObject({ status: "unsupported", counts: null });
    expect(map.get("26/13")).toMatchObject({ status: "invalid", counts: null });
    expect(map.get("26/14")).toMatchObject({ status: "unclassified", counts: null });
  });

  it("selects the four preceding weeks across month and year boundaries", () => {
    expect(comparisonDates(day)).toEqual(["2026-06-06", "2026-05-30", "2026-05-23", "2026-05-16"]);
    expect(comparisonDates("2024-03-07")[0]).toBe("2024-02-29");
    expect(comparisonDates("2026-01-03")[0]).toBe("2025-12-27");
  });

  it("compares complete same-location windows using pooled shares and per-day count averages", () => {
    const result = compareAttributes([
      row(day),
      row(previous, { passingCount: 90, age30Count: 10, age60Count: 25 }),
      row(earlier, { passingCount: 70, age30Count: 10, age60Count: 5 }),
      row(third, { passingCount: 50, age30Count: 15, age60Count: 10 }),
      row(fourth, { passingCount: 30, age30Count: 5, age60Count: 20 }),
      row(day, { locationId: "25" }),
      row(day, { hourJst: 12 }),
      row("2026-06-12"),
    ], "26", day, 11, 12, "age", true);
    expect(result.current).toMatchObject({ total: 100, classified: 50, coverage: 0.5, status: "ok" });
    expect(result.total).toEqual({ count: 100, mean: 60, delta: 40, rate: 40 / 60 });
    expect(result).toMatchObject({ validGroupDays: 4, validTotalDays: 4, baselineCoverage: 100 / 240 });
    expect(result.groups).toHaveLength(8);
    expect(result.groups[3]).toMatchObject({
      label: "30代", count: 20, mean: 10, delta: 10, rate: 1, share: 0.4, baselineShare: 0.4, points: 0,
    });
  });

  it("retains total counts when camera 26 has no classifications", () => {
    const result = compareAttributes([
      row(day, { age30Count: 0, age60Count: 0, maleCount: 0, femaleCount: 0 }),
      row(previous),
    ], "26", day, 11, 12, "age", true);
    expect(result.current).toMatchObject({ status: "unclassified", total: 100, classified: 0, coverage: 0, counts: null });
    expect(result.groups[3]).toMatchObject({ count: null, mean: 20, delta: null, rate: null, points: null });
  });

  it("keeps classification coverage visible but excludes a partially classified day's group totals", () => {
    const rows = [
      row(day), row(day, { hourJst: 12 }),
      row(previous), row(previous, { hourJst: 12, age30Count: 0, age60Count: 0 }),
    ];
    const result = compareAttributes(rows, "26", day, 11, 13, "age", true);
    expect(result.days[0]).toMatchObject({
      status: "unclassified", total: 200, classified: 50, coverage: 0.25, counts: null,
    });
    expect(result).toMatchObject({ validTotalDays: 1, validGroupDays: 0, baselineCoverage: null });
    expect(result.groups[3]).toMatchObject({ count: 40, mean: null, delta: null, baselineShare: null });
  });

  it("counts verified zeros as valid with undefined ratios when their denominator is zero", () => {
    const zero = { passingCount: 0, age30Count: 0, age60Count: 0 };
    const result = compareAttributes([row(day, zero), row(previous, zero)], "26", day, 11, 12, "age", true);
    expect(result.current).toMatchObject({ status: "zero", total: 0, classified: 0, coverage: null });
    expect(result).toMatchObject({ validGroupDays: 1, validTotalDays: 1, baselineCoverage: null });
    expect(result.total).toEqual({ count: 0, mean: 0, delta: 0, rate: null });
    expect(result.groups[3]).toMatchObject({ count: 0, mean: 0, share: null, baselineShare: null, points: null });
  });

  it("tracks missing attributes on one axis independently of the other axis", () => {
    const rows = [row(day, { age30Count: null }), row(previous)];
    const age = compareAttributes(rows, "26", day, 11, 12, "age", true);
    const sex = compareAttributes(rows, "26", day, 11, 12, "sex", true);
    expect(age.current).toMatchObject({ status: "missing", total: 100, classified: null });
    expect(sex.current).toMatchObject({ status: "ok", total: 100, classified: 80, coverage: 0.8, counts: [35, 45] });
    expect(sex.groups.map(group => group.label)).toEqual(["男性", "女性"]);
  });

  it("keeps known non-support, attribute outage and absent observations distinct", () => {
    const rows = [
      row(day),
      row(previous, { qualityFlag: "device_outage_notice" }),
      row(earlier, { qualityFlag: "device_outage_notice", passingCount: null }),
      row(third, { qualityFlag: "all_zero_unannotated", passingCount: 0 }),
    ];
    const result = compareAttributes(rows, "26", day, 11, 12, "age", true);
    expect(result.days.map(item => [item.status, item.total])).toEqual([
      ["outage", 100], ["outage", null], ["suspect", null], ["missing", null],
    ]);
    expect(result).toMatchObject({ validGroupDays: 0, validTotalDays: 1 });
    for (const locationId of ["06", "07"]) {
      const unsupported = compareAttributes([row(day, { locationId })], locationId, day, 11, 12, "age", null);
      expect(unsupported.current).toMatchObject({ status: "unsupported", total: 100, counts: null });
    }
  });

  it("excludes hours missing from the window and rejects excess classification counts", () => {
    const rows = [row(day, { passingCount: 25 }), row(day, { hourJst: 12 }), row(previous)];
    const result = compareAttributes(rows, "26", day, 11, 13, "age", true);
    expect(result.current).toMatchObject({ status: "invalid", total: 125, counts: null });
    expect(result.days[0]).toMatchObject({ status: "missing", total: null, counts: null });
    expect(result).toMatchObject({ validGroupDays: 0, validTotalDays: 0 });
  });
});
