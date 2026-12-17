import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { inputs, ledger, study } from "../src/passages/attribute-study.js";
import type { Result } from "../src/passages/attribute-study.js";
import { report } from "../src/passages/attribute-report.js";
import { saveReceipt } from "../src/passages/receipts.js";

const camera = { location_id: "01", supports_attributes: true };
const unsupported = { location_id: "06", supports_attributes: false };
const date = "2026-11-15";
const asOf = "2026-11-17T00:00:00+09:00";
let root: string;
beforeEach(() => { root = mkdtempSync(join(tmpdir(), "attribute-study-")); });
afterEach(() => rmSync(root, { recursive: true, force: true }));

function add(day: string, count: number, at: string, site = camera, classified = count) {
  const hours = Array.from({ length: 24 }, (_, i) => i);
  const row = (group: string, name: string, n: number) => [group, name, ...hours.map(h => h === 6 ? 0 : n)];
  const csv = [
    ["項目", "データ名", ...hours.map(() => "")], ["時間", "", ...hours.map(h => h + ":00")],
    row("人流", "通行人数", count),
    ...hours.slice(0, 8).map(i => row("年代", String(i * 10), i === 3 ? classified : 0)),
    row("性別", "男性", 0), row("性別", "女性", classified),
  ].map(r => r.join(",")).join("\r\n");
  const receipt = saveReceipt(root, { date: day, camera: site }, {
    http_status: 200, status: "available", original_dataset_version: "fixture-v1",
  }, at, iconv.encode(csv, "cp932"));
  expect(receipt.status).toBe("available");
}

describe("next-day attribute backtest", () => {
  it("uses only earlier days and editions received by 21:10 JST, even after the cache sees a correction", () => {
    add("2026-11-08", 12, "2026-11-09T02:00:00+09:00");
    add("2026-11-08", 20, "2026-11-14T12:10:00Z", camera, 16);
    add("2026-11-08", 800, "2026-11-14T21:10:00.000001+09:00");
    add("2026-11-01", 999, "2026-11-15T02:00:00+09:00");
    add("2026-11-14", 999, "2026-11-14T21:00:00+09:00");
    add(date, 999, "2026-11-16T02:00:00+09:00");
    const { read } = ledger({ root, asOf });
    expect(read({ date: "2026-11-08", camera })[5].total).toBe(800);
    const [slot] = inputs(read, { date, camera });
    expect(slot.base).toEqual([20, 20, 20, 20]);
    expect(slot.age.features).toMatchObject({ weeks: 1, coverage: 0.8, mean: [0, 0, 0, 16, 0, 0, 0, 0] });
    expect(slot.sex.features?.mean).toEqual([0, 16]);
    const replay = ledger({ root, asOf, archiveVersion: "fixture-v1" });
    expect(inputs(replay.read, { date, camera })[0].sex.features?.previous).toEqual([0, 12]);
    expect(() => inputs(ledger({ root, asOf, archiveVersion: "wrong" }).read, { date, camera })).toThrow(/archive/);
  });

  it("separates backfill from as-of training", () => {
    add("2026-11-01", 30, "2026-11-02T02:00:00+09:00");
    add("2026-11-08", 40, "2026-11-16T02:00:00+09:00");
    const options = { root, from: date, to: date, asOf, cameras: [camera] };
    expect(() => study(options, () => {})).toThrow(/training/);
    const replay = study({ ...options, archiveVersion: "fixture-v1" }, () => {});
    expect(replay.training.samples).toBe(18);
  });

  it("keeps valid totals and evaluates only common slots, including measured zero and a missing prior week", () => {
    const unclassified = { location_id: "26", supports_attributes: true };
    for (const site of [camera, unsupported, unclassified]) {
      for (const day of ["2026-10-25", "2026-11-01", date]) {
        add(day, 20, day + "T23:59:00+09:00", site, site === unclassified ? 0 : 16);
      }
    }
    const rows: Result[] = [];
    const totalsOnly = study({ root, from: date, to: date, asOf, cameras: [unsupported] }, r => {
      expect(r.forecast.used).toBe(false);
      expect(r.forecast.plain).not.toBeNull();
      expect(r.forecast.withAttributes).toBe(r.forecast.plain);
    });
    expect(totalsOnly.training.paired).toBe(0);
    const options = { root, from: date, to: date, asOf, cameras: [camera, unsupported, unclassified] };
    study(options, r => rows.push(r));
    add("2026-11-01", 900, "2026-11-15T02:00:00+09:00");
    add(date, 700, "2026-11-16T02:00:00+09:00");
    const corrected: Result[] = [];
    study(options, r => corrected.push(r));
    expect(corrected.map(r => r.forecast)).toEqual(rows.map(r => r.forecast));
    expect(corrected[0].actual.total).toBe(700);
    for (const r of rows.filter(r => r.location !== "01" && r.hour === 5)) {
      expect(r.actual.age.status).toBe(r.location === "06" ? "unsupported" : "unclassified");
      expect(r.forecast.plain).toBeCloseTo(20);
      expect(r.forecast.withAttributes).toBe(r.forecast.plain);
      expect(r.forecast.age.predicted).toBeNull();
    }
    const summary = report();
    for (const r of rows) summary.record(r);
    const { scores, quality } = summary.result();
    expect(scores["all/total"]).toMatchObject({ count: 57, coverage: 1 });
    expect(scores["hour/6/total"].metrics.plain.wape).toBeNull();
    expect(scores["site/01/age/30代"]).toMatchObject({ observed: 19, count: 0 });
    expect(scores["candidate/age"].count).toBe(18 * 8);
    expect(quality["site/01/age"].gap).toBe(18 * 4);
    expect(quality["site/01/sex"].predictedGap).toBeCloseTo(18 * 4);
    expect(quality["site/26/age"].rate).toBe(0);
    expect(quality["site/06/age"].rate).toBeNull();
    expect(quality["site/06/age"].gap).toBeNull();
    expect(scores["site/06/age/30代"].metrics.predicted).toEqual({ mae: null, wape: null });
  });
});

it("measures common series separately from paired comparisons and leaves zero-denominator WAPE undefined", () => {
  for (const day of ["2026-11-01", "2026-11-08", date]) {
    add(day, day === date ? 4 : 12, day + "T23:59:00+09:00");
  }
  const summary = report();
  study({ root, from: date, to: date, asOf, cameras: [camera] }, summary.record);
  const { scores } = summary.result();
  const female = scores["site-hour/01/5/sex/女性"];
  expect(female).toMatchObject({ slots: 1, observed: 1, count: 1, coverage: 1, actual: 4,
    metrics: { previous: { mae: 8, wape: 2 }, mean: { mae: 8, wape: 2 } } });
  expect(female.metrics.predicted.mae).toBeCloseTo(8);
  expect(scores["all/sex/男性"].metrics.predicted.wape).toBeNull();
  expect(scores["small/sex"].count).toBe(18);
  expect(scores["all/sex"].metrics.predicted.wape).toBeCloseTo(2);
});
