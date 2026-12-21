import { describe, expect, it, vi } from "vitest";
import { aggregateHours, compareValues } from "../src/conversation/operations.js";
import { presentationFor } from "../apps/web/src/conversation/presentation.js";

describe("conversation result invariants", () => {
  it("K01 distinguishes display-only requests from a new selection or unavailable detail", () => {
    const answer = { result: { view: "chart" as const }, mode: "component" };
    expect(presentationFor("表にして", answer)).toBe("table");
    expect(presentationFor("それをグラフで見せて", answer)).toBe("chart");
    expect(presentationFor("マルート前を表にして", answer)).toBeUndefined();
    expect(presentationFor("14時のグラフ", answer)).toBeUndefined();
    expect(presentationFor("表にして", { ...answer, issue: "notice" })).toBeUndefined();
    expect(presentationFor("表にして", { ...answer, comparison: { kind: "dates" } })).toBeUndefined();
    expect(presentationFor("表にして", { ...answer, mode: "agent" })).toBeUndefined();
    expect(presentationFor("グラフにして")).toBeUndefined();
  });

  it("K02 K03 keeps both the direction and the denominator", () => {
    expect(compareValues(5, 8)).toEqual({ difference: 3, percent: 60 });
    expect(compareValues(8, 5)).toEqual({ difference: -3, percent: -37.5 });
  });

  it("K04 distinguishes a gap inside a range from a comparison at its boundaries", () => {
    const read = (hour: number) => [5, null, 8][hour - 12];
    expect(aggregateHours(12, 14, "sum", read)).toBeNull();
    expect(aggregateHours(12, 14, "mean", read)).toBeNull();
    expect(compareValues(read(12), read(14)).difference).toBe(3);
  });

  it("K06 K11 uses one operation for different measures and preserves precision", () => {
    const passages = (hour: number) => [5, 12, 8][hour - 12];
    const departures = (hour: number) => [2, 4, 3][hour - 12];
    expect(aggregateHours(12, 14, "sum", passages)).toBe(25);
    expect(aggregateHours(12, 14, "sum", departures)).toBe(9);
    expect(aggregateHours(12, 14, "mean", passages)).toBeCloseTo(25 / 3, 12);
    const read = vi.fn();
    for (const [start, end] of [[-1, 12], [10, 24], [12, 10], [12.5, 14]])
      expect(aggregateHours(start, end, "sum", read)).toBeNull();
    expect(read).not.toHaveBeenCalled();
  });

  it("K12 handles zero and missing values independently", () => {
    expect(compareValues(0, 120)).toEqual({ difference: 120, percent: null });
    expect(compareValues(120, 0)).toEqual({ difference: -120, percent: -100 });
    for (const missing of [null, NaN, Infinity]) {
      expect(compareValues(missing, 120)).toEqual({ difference: null, percent: null });
      expect(aggregateHours(12, 13, "sum", () => missing)).toBeNull();
    }
  });
});
