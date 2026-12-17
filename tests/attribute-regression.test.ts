import { describe, expect, it } from "vitest";
import { fitRidge } from "../src/passages/attribute-regression.js";

describe("fitRidge", () => {
  it("matches the analytic ridge solution on standardized features", () => {
    const f = fitRidge([
      { x: [-1], y: 9 },
      { x: [1], y: 11 },
    ]);
    // z = x, w = 1 / (1 + 0.01), intercept = 10
    expect(f([1])).toBeCloseTo(10 + 1 / 1.01, 10);
    expect(f([-1])).toBeCloseTo(10 - 1 / 1.01, 10);
    expect(f([0])).toBeCloseTo(10, 10);
  });

  it("is invariant to feature scaling and offset", () => {
    const base = [-1, 0, 2, 5];
    const ys = [10, 12, 15, 21];
    const f1 = fitRidge(base.map((v, i) => ({ x: [v], y: ys[i] })));
    const f2 = fitRidge(base.map((v, i) => ({ x: [v * 1000 + 7], y: ys[i] })));
    expect(f2([3 * 1000 + 7])).toBeCloseTo(f1([3]), 8);
  });

  it("stays finite with collinear features and splits the weight", () => {
    const xs = [1, 2, 3, 4, 5];
    const f = fitRidge(xs.map((v) => ({ x: [v, 2 * v], y: 10 + v })));
    expect(f([4, 6])).toBeCloseTo(13 + 1 / 2.01, 10);
    expect(f([3, 8])).toBeCloseTo(13 + 1 / 2.01, 10);
  });

  it("ignores constant columns", () => {
    const rows = [1, 2, 3, 4].map((v) => ({ x: [v, 5], y: 10 + v }));
    const f = fitRidge(rows);
    const g = fitRidge(rows.map((r) => ({ x: [r.x[0]], y: r.y })));
    expect(f([2.5, 5])).toBeCloseTo(g([2.5]), 10);
    expect(Number.isFinite(f([2.5, 99]))).toBe(true);
  });

  it("clips predictions to be non-negative", () => {
    const f = fitRidge([
      { x: [0], y: 1 },
      { x: [1], y: 0 },
      { x: [2], y: 0 },
    ]);
    expect(f([1000])).toBe(0);
  });

  it("throws on empty training data and bad dimensions", () => {
    expect(() => fitRidge([])).toThrow();
    expect(() =>
      fitRidge([
        { x: [1, 2], y: 1 },
        { x: [1], y: 2 },
      ]),
    ).toThrow();
    const f = fitRidge([{ x: [1, 2], y: 3 }]);
    expect(() => f([1])).toThrow();
  });
});
