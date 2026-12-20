import { describe, expect, it } from "vitest";
import { compareUsual } from "../src/conversation/usual.js";

type Data = Record<string, (number | null)[]>;
const reader = (data: Data) => (date: string, hour: number) => data[date]?.[hour] ?? null;

describe("compareUsual", () => {
  it("reuses comparison dates across a year boundary (same weekday, Saturdays)", () => {
    // 2027-01-02 is a Saturday.
    const result = compareUsual("2027-01-02", 10, 10, "hour", () => 1);
    expect(result.days.map(d => d.date)).toEqual(["2026-12-26", "2026-12-19", "2026-12-12", "2026-12-05"]);
    expect(new Date("2026-12-05T00:00:00Z").getUTCDay()).toBe(6);
  });

  it("excludes days with any missing hour but keeps zero as valid", () => {
    const data: Data = {
      "2026-12-19": [10, 20],
      "2026-12-12": [0, 0],
      "2026-12-05": [5, null],
      "2026-11-28": [],
    };
    const result = compareUsual("2026-12-26", 0, 1, "sum", reader({ ...data, "2026-12-26": [30, 30] }));
    expect(result.validDays).toBe(2);
    expect(result.days.map(d => d.value)).toEqual([30, 0, null, null]);
    expect(result.before).toBe(15);
    expect(result.now).toBe(60);
    expect(result.percent).toBe(300);
  });

  it("distinguishes day total, mean per hour and single hour without rounding", () => {
    const data: Data = {
      "2026-12-26": [1, 2, 4],
      "2026-12-19": [1, 1, 1],
      "2026-12-12": [1, 1, 2],
    };
    const read = reader(data);
    const sum = compareUsual("2026-12-26", 0, 2, "sum", read);
    expect(sum.now).toBe(7);
    expect(sum.before).toBe(3.5);
    expect(sum.percent).toBe(100);

    const mean = compareUsual("2026-12-26", 0, 2, "mean", read);
    expect(mean.now).toBeCloseTo(7 / 3, 12);
    expect(mean.before).toBeCloseTo(3.5 / 3, 12);
    expect(mean.percent).toBeCloseTo(100, 10);

    const hour = compareUsual("2026-12-26", 2, 2, "hour", read);
    expect(hour.now).toBe(4);
    expect(hour.before).toBe(1.5);
    expect(hour.percent).toBeCloseTo((4 - 1.5) / 1.5 * 100, 12);
  });

  it("returns null percent for missing current value or null/zero baseline", () => {
    const missingNow = compareUsual("2026-12-26", 0, 0, "hour", reader({ "2026-12-19": [3] }));
    expect(missingNow.now).toBeNull();
    expect(missingNow.before).toBe(3);
    expect(missingNow.percent).toBeNull();

    const zeroBase = compareUsual("2026-12-26", 0, 0, "hour", reader({ "2026-12-26": [5], "2026-12-19": [0] }));
    expect(zeroBase.before).toBe(0);
    expect(zeroBase.validDays).toBe(1);
    expect(zeroBase.percent).toBeNull();

    const noBase = compareUsual("2026-12-26", 0, 0, "hour", reader({ "2026-12-26": [5] }));
    expect(noBase.before).toBeNull();
    expect(noBase.validDays).toBe(0);
    expect(noBase.percent).toBeNull();

    const zeroNow = compareUsual("2026-12-26", 0, 0, "hour", reader({ "2026-12-26": [0], "2026-12-19": [4] }));
    expect(zeroNow.now).toBe(0);
    expect(zeroNow.percent).toBe(-100);
  });
});
