import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { dailyTick } from "../src/passages/daily.js";
import { readDayAhead } from "../src/passages/day-ahead.js";
import { adjustedCount, annualForDay } from "../src/passages/annual-events.js";
import { rangeTargets, saveReceipt, timestampJst } from "../src/passages/receipts.js";

const cutoff = timestampJst("2027-05-31T20:00:00+09:00");
const fetched = "2026-06-03T12:00:00+09:00";
const targetDay = "2027-06-01";
const historicalDay = "2026-06-01";
const camera = { location_id: "07", supports_attributes: false };
const hours = Array.from({ length: 24 }, (_, hour) => hour + ":00");

function csv(defaultCount: number, atFive: number | "" = defaultCount, notice = false) {
  const rows = [
    ["項目", "データ名", ...hours.map(() => "")],
    ["時間", "", ...hours],
    ["人流", "通行人数", ...hours.map((_, hour) => hour === 5 ? atFive : defaultCount)],
  ];
  if (notice) rows.push(["【お知らせ】機器トラブル"]);
  return iconv.encode(rows.map(row => row.join(",")).join("\r\n"), "cp932");
}

const prior = {
  series_id: "sanno", date: "2026-05-31", status: "held",
  published_at: "2026-06-03T09:00:00+09:00", fetched_at: fetched,
  source: "https://example.com/sanno/2026", exclude_dates: ["2026-05-25"],
};
const current = {
  series_id: "sanno", date: "2027-05-31", status: "scheduled",
  published_at: "2027-05-01T09:00:00+09:00", fetched_at: "2027-05-01T10:00:00+09:00",
  source: "https://example.com/sanno/2027", exclude_dates: [],
};

describe("annual event adjustment", () => {
  let root: string;
  function calendar(...entries: unknown[]) {
    writeFileSync(join(root, "annual-events.json"), JSON.stringify(entries));
  }

  function save(day: string, count: number, opts: { atFive?: number | ""; notice?: boolean; received?: string } = {}) {
    const [target] = rangeTargets({ from: day, to: day }, [camera]);
    const receipt = saveReceipt(root, target, { status: "available", http_status: 200 },
      opts.received ?? fetched, csv(count, opts.atFive, opts.notice));
    expect(receipt.status).toBe("available");
  }

  function validHistory() {
    save(historicalDay, 80);
    // 2026-06-01 and its control dates are Mondays. The closest valid values
    // are 20, 10, 40 and 30. Measured zero is still valid at 05:00.
    save("2026-05-25", 900); // Listed in exclude_dates.
    save("2026-05-18", 20, { atFive: 0 });
    save("2026-05-11", 0); // Unannotated all-zero day.
    save("2026-05-04", 1000); // Golden Week.
    save("2026-04-27", 10);
    save("2026-04-20", 40);
    save("2026-04-13", 30);
    save("2026-04-06", 800); // Fifth valid day.
    save("2026-04-26", 2000); // Wrong weekday.
    save("2026-05-31", 1000); // Wrong event day.
  }

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pulse-annual-events-"));
    calendar(prior, current);
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));

  it("uses the prior edition's matching day and half the hourly difference from the median", () => {
    validHistory();
    const result = annualForDay(root, targetDay, cutoff);
    expect(result).toMatchObject({
      series_id: "sanno", day_index: 2, profile_sha256: expect.stringMatching(/^[0-9a-f]{64}$/),
    });
    expect(result?.offsets["07"]).toEqual([
      0, 0, 0, 0, 0, 30, ...Array<number>(18).fill(27.5),
    ]);
    expect(annualForDay(root, targetDay, cutoff)).toEqual(result);
    expect(annualForDay(root, "2027-06-03", cutoff)).toBeUndefined();
  });

  it("keeps the eligible schedule and observations when fetched corrections are after the cutoff", () => {
    validHistory();
    const before = annualForDay(root, targetDay, cutoff);
    expect(before).toBeDefined();
    save(historicalDay, 160, { received: "2027-05-31T20:30:00+09:00" });
    calendar(prior, current, {
      ...current, status: "cancelled", published_at: "2027-05-31T19:00:00+09:00",
      fetched_at: "2027-05-31T21:00:00+09:00",
    });

    expect(annualForDay(root, targetDay, cutoff)).toEqual(before);
    const corrected = annualForDay(root, targetDay, timestampJst("2027-05-31T20:45:00+09:00"));
    expect(corrected?.offsets["07"][6]).toBe(67.5);
    expect(corrected?.profile_sha256).not.toBe(before?.profile_sha256);
    expect(annualForDay(root, targetDay, timestampJst("2027-05-31T21:00:00+09:00"))).toBeUndefined();
  });

  it("skips cancelled dates and a prior edition that was merely scheduled", () => {
    validHistory();
    for (const editions of [
      [prior, { ...current, cancelled_days: [2] }],
      [{ ...prior, cancelled_days: [2] }, current],
      [{ ...prior, status: "scheduled" }, current],
      [prior],
      [current],
    ]) {
      calendar(...editions);
      expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
    }
  });

  it("requires at least three usable controls, excluding missing and annotated days", () => {
    save(historicalDay, 80);
    save("2026-05-18", 20, { notice: true });
    save("2026-05-11", 0);
    save("2026-05-25", 900); // Explicitly excluded.
    save("2026-05-04", 1000); // Golden Week.
    save("2026-04-27", 30);
    save("2026-04-20", 40);
    save("2026-04-06", 60, { received: "2027-05-31T21:00:00+09:00" });
    expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
    save("2026-04-13", 50);
    expect(annualForDay(root, targetDay, cutoff)?.offsets["07"][6]).toBe(20);
  });

  it("skips a partial control day with one missing hour", () => {
    save(historicalDay, 80);
    save("2026-05-18", 1000, { atFive: "" });
    save("2026-05-11", 10);
    save("2026-04-27", 20);
    save("2026-04-20", 30);
    save("2026-04-13", 40);
    expect(annualForDay(root, targetDay, cutoff)?.offsets["07"].slice(5, 7)).toEqual([27.5, 27.5]);
  });

  it("rejects malformed calendars and conflicting revisions", () => {
    validHistory();
    writeFileSync(join(root, "annual-events.json"), "{}");
    expect(() => annualForDay(root, targetDay, cutoff)).toThrow("Expected an annual event calendar");

    calendar(prior, { ...current, published_at: "invalid" });
    expect(() => annualForDay(root, targetDay, cutoff)).toThrow("Invalid annual event timestamp");

    calendar(prior, { ...current, exclude_dates: [42] });
    expect(() => annualForDay(root, targetDay, cutoff)).toThrow("Invalid annual event record");

    calendar(prior, current, { ...current, status: "cancelled" });
    expect(() => annualForDay(root, targetDay, cutoff)).toThrow("Conflicting annual event revisions");
    expect(annualForDay(root, "2027-06-30", cutoff)).toBeUndefined();
  });

  it("selects a later correction regardless of the order of conflicting old announcements", () => {
    validHistory();
    const cancelled = { ...current, status: "cancelled" };
    const latest = { ...current, published_at: "2027-05-02T09:00:00+09:00", fetched_at: "2027-05-02T09:05:00+09:00" };
    calendar(prior, latest, cancelled, current);
    const expected = annualForDay(root, targetDay, cutoff);
    expect(expected).toBeDefined();
    calendar(prior, current, cancelled, latest);
    expect(annualForDay(root, targetDay, cutoff)).toEqual(expected);
  });

  it("disables the original dates when a later publication moves the event", () => {
    validHistory();
    const moved = { ...current, date: "2027-06-07", published_at: "2027-05-02T09:00:00+09:00",
      fetched_at: "2027-05-02T11:00:00+09:00" };
    calendar(prior, moved, current);
    expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
  });

  it.each([false, true])("uses a separate historical ledger and preserves issuance on a bad calendar (%s)", async bad => {
    validHistory();
    if (bad) calendar(prior, current, { ...current, status: "cancelled" });
    const dailyRoot = join(root, "daily");
    saveReceipt(dailyRoot, { date: "2027-05-30", camera }, { status: "available", http_status: 200 },
      "2027-05-31T10:00:00+09:00", csv(100));
    const tick = await dailyTick({
      root: dailyRoot, annualRoot: root, cameras: [camera], offline: true,
      now: () => Date.parse("2027-05-31T23:05:00+09:00"),
      predict: ({ horizon }) => ({ metadata: { revision: "test" }, predictions: { "07": Array(horizon).fill(10) } }),
    });
    expect(tick.errors).toHaveLength(bad ? 1 : 0);
    const forecast = readDayAhead(dailyRoot, targetDay);
    expect(forecast.rows).toHaveLength(bad ? 72 : 96);
    if (bad) expect(tick.errors[0]).toMatch(/Conflicting annual event/);
    else expect(forecast.rows.find(r => r.model === "chronos_event" && r.target_at_jst.includes("T05:"))?.predicted_count)
      .toBe(40);
  });

  it("requires usable prior event data", () => {
    validHistory();
    save(historicalDay, 0, { received: "2026-06-04T12:00:00+09:00" });
    expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
  });

  it("preserves a missing forecast and clips a negative adjusted count to zero", () => {
    expect(adjustedCount(null, 40)).toBeNull();
    expect(adjustedCount(0, 0)).toBe(0);
    expect(adjustedCount(10, -20)).toBe(0);
    expect(adjustedCount(10, 2.5)).toBe(12.5);
  });
});
