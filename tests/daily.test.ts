import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { dailyTick } from "../src/passages/daily.js";
import { readDayAhead } from "../src/passages/day-ahead.js";
import { saveReceipt } from "../src/passages/receipts.js";
import type { Predict } from "../src/passages/update-today.js";

const cameras = [{ location_id: "07", supports_attributes: false }];
const through = "2027-01-09";
const predict: Predict = ({ horizon }) => ({
  metadata: { model: "amazon/chronos-3-small", revision: "synthetic" },
  predictions: { "07": Array.from({ length: horizon }, (_, i) => i) },
});
const hours = Array.from({ length: 24 }, (_, h) => h + ":00");
const csv = iconv.encode([
  ["項目", "データ名", ...hours.map(() => "")],
  ["時間", "", ...hours], ["人流", "通行人数", ...hours.map(() => 25)],
].map(row => row.join(",")).join("\r\n"), "cp932");
const clock = (at: string) => () => Date.parse(at + ":00+09:00");
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "daily-"));
  for (const date of ["2027-01-05", "2027-01-06", "2027-01-07", "2027-01-08"]) {
    saveReceipt(root, { date, camera: cameras[0] }, { http_status: 200, status: "available" },
      date === "2027-01-08" ? "2027-01-09T01:05:00+09:00" : "2027-01-08T01:05:00+09:00", csv);
  }
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

it("issues once after 21 JST, updates separately, evaluates delayed counts, and stops", async () => {
  const request = vi.fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(null, { status: 404 }))
    .mockResolvedValueOnce(new Response(new Uint8Array(csv)));
  const run = (at: string) => dailyTick({ root, cameras, predict, request, now: clock(at), through });
  expect((await run("2027-01-08T20:59")).forecast).toBeUndefined();
  const first = await run("2027-01-08T21:10");
  expect(first.forecast).toMatchObject({ status: "published", day: through, slots: 72 });
  const forecast = readDayAhead(root, through);
  expect(forecast.inputs.every(row => row.date < "2027-01-08")).toBe(true);
  expect((await run("2027-01-08T22:10")).forecast?.status).toBe("unchanged");
  expect((await run("2027-01-09T01:10")).intraday?.status).toBe("published");
  expect((await run("2027-01-09T22:10")).forecast).toBeUndefined();
  await run("2027-01-10T00:59");
  expect(request).not.toHaveBeenCalled();
  const missing = await run("2027-01-10T01:10");
  expect(missing.evaluations?.[0]).toMatchObject({ available_camera_days: 0 });
  await run("2027-01-10T02:09");
  expect(request).toHaveBeenCalledTimes(1);
  const ready = await run("2027-01-10T02:10");
  expect(ready.evaluations?.[0]).toMatchObject({ available_camera_days: 1 });
  const dir = ready.evaluations?.[0]?.directory;
  if (!dir) throw new Error("Missing evaluation output");
  const scores = JSON.parse(readFileSync(join(dir, "gold_model_metrics.json"), "utf8"));
  expect(scores.by_model.chronos_small.core_05_23).toMatchObject({ matched: 19, mae: 13 });
  expect((await run("2027-01-11T08:10")).evaluations?.[0]?.status).toBe("unchanged");
  expect(readDayAhead(root, through)).toEqual(forecast);
  expect((await run("2027-01-13T01:10")).finished).toBe(true);
  expect(request).toHaveBeenCalledTimes(2);
});

it("persists the request pause on a long Retry-After without blocking local issuance", async () => {
  const request = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, {
    status: 429, headers: { "Retry-After": "86400" },
  }));
  const run = (at: string) => dailyTick({ root, cameras, predict, request, now: clock(at) });
  expect((await run("2027-01-10T08:10")).errors).toHaveLength(1);
  const later = await run("2027-01-10T21:10");
  expect(later.acquisition).toMatchObject({ status: "paused" });
  expect(later.forecast?.status).toBe("published");
  expect(request).toHaveBeenCalledTimes(1);
});

it("stops a slow acquisition before the next request and persists the successful receipt", async () => {
  let now = clock("2027-01-11T08:10")();
  const request = vi.fn<typeof fetch>().mockImplementation(async () => {
    now += 90_000;
    return new Response(new Uint8Array(csv));
  });
  const slow = await dailyTick({ root, cameras, predict, request, now: () => now, through: "2027-01-11" });
  expect(slow.acquisition).toMatchObject({ available: 1, stopped: "Daily acquisition budget reached" });
  expect(slow.intraday?.status).toBe("published");
  expect(request).toHaveBeenCalledTimes(1);
  await dailyTick({ root, cameras, predict, request, now: () => now, through: "2027-01-11" });
  expect(String(request.mock.calls[1][0])).toContain("07_20270109.csv");
});
