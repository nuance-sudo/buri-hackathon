import { describe, expect, it } from "vitest";
import type { Day } from "../src/passages/attributes.js";
import { attributeBaselines, attributeFeatures } from "../src/passages/attribute-features.js";

const day = (status: Day["status"], counts: number[] | null, total: number | null = null): Day => {
  const classified = counts ? counts.reduce((a, b) => a + b, 0) : null;
  return { date: "2026-01-01", status, total, classified, coverage: classified !== null && total ? classified / total : null, counts };
};
const ok = (counts: number[], total = counts.reduce((a, b) => a + b, 0)) => day("ok", counts, total);
const zero = (n = 2) => day("zero", Array(n).fill(0), 0);

describe("attributeFeatures", () => {
  it("requires four weeks", () => {
    expect(() => attributeFeatures([ok([1, 1])])).toThrow();
    expect(() => attributeBaselines([])).toThrow();
  });

  it("computes sex features with zero weeks and denominator gaps", () => {
    const weeks = [ok([2, 6], 16), zero(), ok([4, 0], 4), day("missing", null)];
    expect(attributeFeatures(weeks)).toEqual({
      previous: [2, 6], mean: [2, 2], shares: [0.5, 0.5], coverage: 12 / 20, weeks: 3,
    });
  });

  it("computes age features with an invalid previous week", () => {
    const a = [1, 0, 0, 0, 0, 0, 0, 3];
    const b = [3, 0, 0, 0, 0, 0, 0, 1];
    const result = attributeFeatures([day("unsupported", null, 9), ok(a), ok(b), day("outage", null)]);
    expect(result?.previous).toBeNull();
    expect(result?.mean).toEqual([2, 0, 0, 0, 0, 0, 0, 2]);
    expect(result?.shares[0]).toBe(0.5);
    expect(result?.weeks).toBe(2);
  });

  it("returns null for unusable weeks", () => {
    const bad = [day("unclassified", null, 5), day("missing", null), day("unsupported", null, 3), day("ok", null, 3)];
    expect(attributeFeatures(bad)).toBeNull();
    expect(attributeBaselines(bad)).toEqual({ previous: null, mean: null });
  });

  it("keeps baselines for zero-only weeks while features are null", () => {
    const weeks = [zero(), zero(), day("missing", null), zero()];
    expect(attributeFeatures(weeks)).toBeNull();
    expect(attributeBaselines(weeks)).toEqual({ previous: [0, 0], mean: [0, 0] });
  });

  it("ignores previous when missing in baselines", () => {
    expect(attributeBaselines([day("missing", null), ok([2, 4]), zero(), ok([4, 2])]))
      .toEqual({ previous: null, mean: [2, 2] });
  });
});
