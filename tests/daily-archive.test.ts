import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { expect, it } from "vitest";
import { checkObservations, extractLedger, mergeForecast, serviceFor } from "../src/api/daily-archive.js";
import type { ForecastDay } from "../src/contracts/forecast.js";

function sample(day = "2026-12-14"): ForecastDay {
  return {
    day, primary: "chronos_small", models: [],
    sites: Array.from({ length: 27 }, (_, i) => ({
      locationId: String(i + 1).padStart(2, "0"),
      observations: null, predictions: { latest: Array(24).fill(5) },
    })),
  };
}

it("preserves backtests, accepts valid zero and rejects missing observations or changed predictions", () => {
  const previous = sample();
  const backtest = { ...sample("2026-12-13"), recalculated: true };
  const base = { days: [previous, backtest] };
  expect(mergeForecast({ days: [] }, { days: [] }, previous.day)).toEqual({ days: [] });
  const next = sample();
  expect(() => mergeForecast(base, { days: [next] }, next.day)).toThrow("not available");
  next.sites[0].observations = Array(24).fill(0);
  const result = mergeForecast(base, { days: [next] }, next.day);
  expect(result.days).toEqual([next, backtest]);
  const damaged = structuredClone(next);
  damaged.sites[0].observations![0] = null;
  expect(() => mergeForecast(result, { days: [damaged] }, next.day)).toThrow("Lost");
  next.sites[0].predictions.latest[0] = 100;
  expect(() => mergeForecast(base, { days: [next] }, next.day)).toThrow("changed");
});

it("checks all 24 hours including sites with no evaluation", () => {
  const day = sample();
  const measured = new Map([["2026-12-14T23:00:00+09:0027", 0]]);
  expect(() => checkObservations(day, measured)).toThrow("disagree");
  day.sites[26].observations = [...Array(23).fill(null), 0];
  checkObservations(day, measured);
  day.sites.pop();
  expect(() => checkObservations(day, measured)).toThrow("camera");
});

it("uses the timetable exception on New Year's Eve and limits extrapolation to the exhibition", () => {
  expect(serviceFor("2026-12-14")).toBe("平日");
  expect(serviceFor("2026-12-31")).toBe("土日祝");
  expect(serviceFor("2027-01-01")).toBe("土日祝");
  expect(serviceFor("2027-01-09")).toBe("土日祝");
  expect(() => serviceFor("2027-01-10")).toThrow("Outside");
});

it("rejects path traversal while extracting the private ledger", () => {
  const root = mkdtempSync(join(tmpdir(), "test-daily-"));
  try {
    const unsafe = zipSync({ "bronze/../escape.json": Buffer.from("{}") });
    expect(() => extractLedger(unsafe, root)).toThrow("Unsafe");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
