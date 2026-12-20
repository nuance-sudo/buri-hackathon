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

  function save(day: string, count: number, opts: {
    atFive?: number | ""; notice?: boolean; received?: string; locationId?: string;
  } = {}) {
    const [target] = rangeTargets({ from: day, to: day }, [{ ...camera, location_id: opts.locationId ?? camera.location_id }]);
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
      predict: ({ horizon }) => ({ metadata: { model: "amazon/chronos-3-small", revision: "test" }, predictions: { "07": Array(horizon).fill(10) } }),
    });
    expect(tick.errors).toHaveLength(bad ? 1 : 0);
    const forecast = readDayAhead(dailyRoot, targetDay);
    expect(forecast.rows).toHaveLength(bad ? 72 : 96);
    if (bad) expect(tick.errors[0]).toMatch(/Conflicting annual event/);
    else expect(forecast.rows.find(r => r.model === "chronos_event" && r.target_at_jst.includes("T05:"))?.predicted_count)
      .toBe(40);
  });

  it("applies venue_id, participation_id and comparable eligibility to every series", () => {
    validHistory();
    const base = [prior, current];
    calendar(...base);
    expect(annualForDay(root, targetDay, cutoff)).toBeDefined();
    const same = { venue_id: "v1", participation_id: "p1" };
    calendar({ ...prior, ...same }, { ...current, ...same });
    expect(annualForDay(root, targetDay, cutoff)).toBeDefined();
    for (const [p, c] of [
      [{ venue_id: "v1" }, {}], [{}, { venue_id: "v1" }], [{ venue_id: "v1" }, { venue_id: "v2" }],
      [{ participation_id: "p1" }, {}], [{}, { participation_id: "p1" }],
      [{ participation_id: "p1" }, { participation_id: "p2" }],
      [{ ...same, comparable: true }, { venue_id: "v1", participation_id: "p2", comparable: true }],
    ]) {
      calendar({ ...prior, ...p }, { ...current, ...c });
      expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
    }
    calendar(prior, { ...current, comparable: false });
    expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
    calendar(prior, { ...current, comparable: true });
    expect(annualForDay(root, targetDay, cutoff)).toBeDefined();
  });

  it("validates the new attributes and treats them as conflicting revisions", () => {
    validHistory();
    for (const bad of [{ venue_id: "" }, { participation_id: 3 }, { comparable: "no" }]) {
      calendar(prior, { ...current, ...bad });
      expect(() => annualForDay(root, targetDay, cutoff)).toThrow("Invalid annual event record");
    }
    for (const alt of [{ participation_id: "p1" }, { comparable: false }, { venue_id: "v1" }]) {
      calendar(prior, current, { ...current, ...alt });
      expect(() => annualForDay(root, targetDay, cutoff)).toThrow("Conflicting annual event revisions");
    }
  });

  it("requires usable prior event data", () => {
    validHistory();
    save(historicalDay, 0, { received: "2026-06-04T12:00:00+09:00" });
    expect(annualForDay(root, targetDay, cutoff)).toBeUndefined();
  });

  it("applies fireworks adjustment only on August 1 from 17:00 through 23:00", () => {
    const old = { ...prior, series_id: "fireworks", date: "2025-08-01" };
    const next = {
      ...current, series_id: "fireworks", date: "2026-08-01",
      published_at: "2026-07-31T18:00:00+09:00", fetched_at: "2026-07-31T19:00:00+09:00",
    };
    const asOf = "2026-07-31T20:00:00+09:00";
    save("2025-08-01", 85);
    save("2025-07-25", 10);
    save("2025-07-18", 20);
    save("2025-07-11", 30);
    save("2025-07-04", 40);
    calendar(old, next);

    expect(annualForDay(root, next.date, asOf)).toMatchObject({
      series_id: "fireworks", day_index: 1,
      offsets: { "07": [...Array<number>(17).fill(0), ...Array<number>(7).fill(30)] },
    });
    expect(annualForDay(root, "2026-08-02", asOf)).toBeUndefined();
    calendar(old, { ...next, date: "2026-08-02" });
    expect(annualForDay(root, next.date, asOf)).toBeUndefined();
  });

  it("uses the prior year's first Sunday in November for the marathon and respects the cutoff", () => {
    const old = { ...prior, series_id: "marathon", date: "2025-11-02" };
    const next = {
      ...current, series_id: "marathon", date: "2026-11-01",
      published_at: "2026-10-31T18:00:00+09:00", fetched_at: "2026-10-31T19:00:00+09:00",
    };
    const asOf = "2026-10-31T20:00:00+09:00";
    save("2025-11-02", 95);
    save("2025-11-01", 999); // The current edition's calendar date fell on Saturday in 2025.
    save("2025-10-26", 10);
    save("2025-10-19", 20);
    save("2025-10-12", 30);
    save("2025-10-05", 40);
    calendar(old, next);

    expect(annualForDay(root, next.date, "2026-10-31T17:59:59+09:00")).toBeUndefined();
    expect(annualForDay(root, next.date, "2026-10-31T18:30:00+09:00")).toBeUndefined();
    const result = annualForDay(root, next.date, asOf);
    expect(result).toMatchObject({
      series_id: "marathon", day_index: 1,
      offsets: { "07": [...Array<number>(5).fill(0), ...Array<number>(19).fill(35)] },
    });
    expect(annualForDay(root, "2026-11-02", asOf)).toBeUndefined();

    calendar(
      old, next,
      { ...next, status: "cancelled", published_at: "2026-10-31T19:30:00+09:00",
        fetched_at: "2026-10-31T20:05:00+09:00" },
    );
    expect(annualForDay(root, next.date, asOf)).toEqual(result);
    expect(annualForDay(root, next.date, "2026-10-31T20:05:00+09:00")).toBeUndefined();

    calendar({ ...old, date: "2025-11-01" }, next);
    expect(annualForDay(root, next.date, asOf)).toBeUndefined();
  });

  it.each([
    ["fireworks", "2026-08-01", "2026-07-31T20:00:00+09:00"],
    ["marathon", "2026-11-01", "2026-10-31T20:00:00+09:00"],
  ])("rejects a day-two cancellation for the one-day %s programme", (series, day, asOf) => {
    calendar({
      ...current, series_id: series, date: day, cancelled_days: [2],
      published_at: "2026-07-01T09:00:00+09:00", fetched_at: "2026-07-02T09:00:00+09:00",
    });
    expect(() => annualForDay(root, day, asOf)).toThrow("Invalid annual event record");
  });

  describe("BuriKaigi adjustment", () => {
    const venue = "toyama-international-conference-center";
    const series = "burikaigi";
    const firstEdition = {
      ...prior, series_id: series, date: "2026-01-09", venue_id: venue,
      published_at: "2026-01-11T09:00:00+09:00", fetched_at: "2026-01-11T12:00:00+09:00",
      exclude_dates: [],
    };
    const nextEdition = {
      ...current, series_id: series, date: "2027-01-08", venue_id: venue,
      published_at: "2026-12-01T09:00:00+09:00", fetched_at: "2026-12-01T12:00:00+09:00",
    };
    const asOf = "2027-01-07T20:00:00+09:00";
    const eventHours = (delta: number) => [
      ...Array<number>(9).fill(0), ...Array<number>(11).fill(delta), ...Array<number>(4).fill(0),
    ];

    function saveBuriKaigiHistory() {
      const observations = [
        ["2026-01-08", 900, 900], // Wrong reference weekday for the Friday forecast.
        ["2026-01-09", 85, 45],
        ["2026-01-10", 185, 85],
        ["2026-01-02", 4000, 4000], // The New Year break excludes both of these days.
        ["2026-01-03", 4000, 4000],
        ["2025-12-26", 10, 10],
        ["2025-12-19", 20, 20],
        ["2025-12-12", 30, 30],
        ["2025-12-05", 40, 40],
        ["2025-12-27", 90, 90],
        ["2025-12-20", 100, 100],
        ["2025-12-13", 110, 110],
        ["2025-12-06", 120, 120],
      ] as const;
      for (const [day, civicPlaza, parking] of observations) {
        save(day, civicPlaza, { locationId: "14" });
        save(day, parking, { locationId: "15" });
        save(day, civicPlaza, { locationId: "07" });
      }
    }

    it("matches Friday and Saturday and adjusts only eligible locations and hours", () => {
      saveBuriKaigiHistory();
      calendar(firstEdition, nextEdition);

      const friday = annualForDay(root, "2027-01-08", asOf);
      const saturday = annualForDay(root, "2027-01-09", "2027-01-08T20:00:00+09:00");
      expect(friday).toMatchObject({ series_id: series, day_index: 1 });
      expect(saturday).toMatchObject({ series_id: series, day_index: 2 });
      expect(friday?.offsets).toEqual({ "14": eventHours(30), "15": eventHours(10) });
      expect(saturday?.offsets).toEqual({ "14": eventHours(40), "15": eventHours(-10) });
      expect(annualForDay(root, "2027-01-07", asOf)).toBeUndefined();
      expect(annualForDay(root, "2027-01-10", asOf)).toBeUndefined();
    });

    it("requires a published schedule and the conference center in both editions", () => {
      saveBuriKaigiHistory();
      const { venue_id: _priorVenue, ...unnamedPrior } = firstEdition;
      const { venue_id: _currentVenue, ...unnamedCurrent } = nextEdition;
      for (const editions of [
        [firstEdition],
        [firstEdition, { ...nextEdition, status: "held" }],
        [firstEdition, { ...nextEdition, fetched_at: "2027-01-07T21:00:00+09:00" }],
        [firstEdition, { ...nextEdition, venue_id: "other-venue" }],
        [unnamedPrior, nextEdition],
        [firstEdition, unnamedCurrent],
      ]) {
        calendar(...editions);
        expect(annualForDay(root, nextEdition.date, asOf)).toBeUndefined();
      }
    });

    it("leaves the 2026 edition unadjusted when the 2025 venue differed", () => {
      const observed2025 = [
        ["2025-01-10", 85],
        ["2024-12-27", 10],
        ["2024-12-20", 20],
        ["2024-12-13", 30],
        ["2024-12-06", 40],
      ] as const;
      for (const [day, count] of observed2025) {
        save(day, count, { locationId: "14", received: "2025-01-12T12:00:00+09:00" });
      }
      const edition2025 = {
        ...firstEdition, date: "2025-01-10", venue_id: "other-venue",
        published_at: "2025-01-12T09:00:00+09:00", fetched_at: "2025-01-12T12:00:00+09:00",
      };
      const edition2026 = {
        ...firstEdition, status: "scheduled", published_at: "2025-12-01T09:00:00+09:00",
        fetched_at: "2025-12-01T12:00:00+09:00",
      };
      const issue2026 = "2026-01-08T20:00:00+09:00";
      calendar({ ...edition2025, venue_id: venue }, edition2026);
      expect(annualForDay(root, edition2026.date, issue2026)).toBeUndefined();

      calendar(edition2025, edition2026);
      expect(annualForDay(root, edition2026.date, issue2026)).toBeUndefined();
    });
  });

  it("preserves a missing forecast and clips a negative adjusted count to zero", () => {
    expect(adjustedCount(null, 40)).toBeNull();
    expect(adjustedCount(0, 0)).toBe(0);
    expect(adjustedCount(10, -20)).toBe(0);
    expect(adjustedCount(10, 2.5)).toBe(12.5);
  });
});
