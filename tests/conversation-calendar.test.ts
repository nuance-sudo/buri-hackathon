import { describe, expect, it } from "vitest";
import { resolveDate, scheduleDates, shiftDate, type Calendar, type Period } from "../src/conversation/calendar.js";

function range(from: string, to: string): string[] {
  const out: string[] = [];
  for (let d = from; d <= to; d = shiftDate(d, 1)) out.push(d);
  return out;
}

const observed = new Set<string>([
  ...range("2025-12-25", "2026-01-07"),
  "2024-02-29",
  ...range("2026-06-01", "2026-06-11"),
  "2026-06-13",
]);
const predicted = new Set<string>([...range("2026-06-14", "2026-06-20"), "2026-06-10"]);
const cal: Calendar = { today: "2026-06-14", latest: "2026-06-13", observed, predicted };
const base: Period = { date: "2026-06-13", forecast: false };
const r = (t: string, b: Period = base) => resolveDate(t, b, cal);

describe("shiftDate", () => {
  it("handles month, year and leap boundaries in UTC", () => {
    expect(shiftDate("2024-02-28", 1)).toBe("2024-02-29");
    expect(shiftDate("2025-02-28", 1)).toBe("2025-03-01");
    expect(shiftDate("2025-12-31", 1)).toBe("2026-01-01");
    expect(shiftDate("2026-01-01", -1)).toBe("2025-12-31");
    expect(shiftDate("2024-03-01", -1)).toBe("2024-02-29");
  });
  it("rejects invalid dates", () => {
    expect(() => shiftDate("2025-02-29", 1)).toThrow();
  });
});

describe("resolveDate: explicit dates", () => {
  it.each([
    "2026-06-10", "２０２６年６月１０日", "2026年6月10日", "2026/6/10", "２０２６／６／１０",
    "6月10日", "6/10", "６/１０", "10日",
  ])("parses %s", (t) => {
    expect(r(`${t}の売上`)).toEqual({ date: "2026-06-10", forecast: false, explicit: true, week: false });
  });

  it("resolves relative days from today", () => {
    expect(r("今日の予測")).toMatchObject({ date: "2026-06-14", forecast: true, explicit: true });
    expect(r("昨日")).toMatchObject({ date: "2026-06-13", forecast: false });
    expect(r("明日")).toMatchObject({ date: "2026-06-15", forecast: true });
    expect(r("明後日")).toMatchObject({ date: "2026-06-16", forecast: true });
  });

  it("uses the latest observed date", () => {
    expect(r("最新の実測")).toEqual({ date: "2026-06-13", forecast: false, explicit: true, week: false });
  });
});

describe("resolveDate: kind", () => {
  it("forecast alone means today", () => {
    expect(r("予測を見せて", { date: "2026-06-01", forecast: false }))
      .toMatchObject({ date: "2026-06-14", forecast: true, explicit: true });
  });
  it("explicit date with only a forecast uses the forecast", () => {
    expect(r("6/15")).toMatchObject({ date: "2026-06-15", forecast: true, explicit: true });
    expect(r("6/10の予測")).toMatchObject({ date: "2026-06-10", forecast: true });
    expect(r("6/10")).toMatchObject({ forecast: false });
  });
  it("does not fill explicit actuals with forecasts", () => {
    const x = r("6/15の実測");
    expect(x.issue).toBeTruthy();
    expect(x).toMatchObject({ date: base.date, forecast: false });
  });
  it("reports unissued forecasts and missing actuals", () => {
    expect(r("6/21の予測").issue).toBeTruthy();
    expect(r("6/12の実測").issue).toBeTruthy();
    expect(r("一昨日の実測").issue).toBeTruthy();
    expect(r("6/12").issue).toBeTruthy();
  });
});

describe("resolveDate: no date information", () => {
  it("keeps base with explicit=false", () => {
    expect(r("売上を教えて")).toEqual({ ...base, explicit: false, week: false });
  });
  it.each(["1日あたりの売上", "50％増えた", "30代の利用者", "10時30分の状況", "12:30時点", "全角１日あたり"])(
    "ignores number-like text: %s",
    (t) => {
      expect(r(t)).toEqual({ ...base, explicit: false, week: false });
    },
  );
});

describe("resolveDate: weeks", () => {
  it.each(["前週と比較", "先週比", "先週から何％増えた"])("comparison %s keeps base", (t) => {
    expect(r(t)).toEqual({ ...base, explicit: false, week: true });
  });
  it("shifts by a week for plain week references", () => {
    expect(r("先週は？")).toMatchObject({ date: "2026-06-06", forecast: false, explicit: true, week: false });
    expect(r("翌週の予測")).toMatchObject({ date: "2026-06-20", forecast: true });
  });
  it("two dates 7 days apart use the later as base", () => {
    expect(r("6/6と6/13の比較")).toEqual({ date: "2026-06-13", forecast: false, explicit: true, week: true });
    expect(r("6/13と6/6を比較")).toMatchObject({ date: "2026-06-13", week: true });
  });
  it("compares two observed dates in chronological order", () => {
    for (const t of ["6/1と6/13の比較", "6/13と6/1の差", "6月1日と13日を比べて"])
      expect(r(t)).toMatchObject({ date: "2026-06-13", dates: ["2026-06-01", "2026-06-13"], week: false });
  });
  it("other multiple dates ask for confirmation and keep base", () => {
    for (const t of ["6/1と6/13", "6/6と6/7と6/13", "6/6と6/6の差", "6/12と6/13の差", "6/10と6/11の予測の差"]) {
      const x = r(t);
      expect(x.issue).toBeTruthy();
      expect(x).toMatchObject({ date: base.date, forecast: false });
    }
  });
});

describe("resolveDate: invalid dates, years and leap days", () => {
  it("flags invalid dates", () => {
    expect(r("2/30").issue).toBeTruthy();
    expect(r("2025年2月29日").issue).toBeTruthy();
    expect(r("13/45").issue).toBeTruthy();
  });
  it.each(["12/28", "12月28日の実測"])("asks before showing last year's observations for %s", text => {
    expect(r(text)).toEqual({
      ...base, explicit: true, week: false,
      issue: "2025年12月28日の実測を表示しますか？", previousActual: "2025-12-28",
    });
  });

  it("uses the current year for month/day only, keeping the selected month for day-only input", () => {
    const prior = { date: "2025-12-30", forecast: false };
    expect(r("6/10", prior)).toMatchObject({ date: "2026-06-10", forecast: false });
    expect(r("6/15", prior)).toMatchObject({ date: "2026-06-15", forecast: true });
    expect(r("28日", prior)).toMatchObject({ date: "2025-12-28" });
    expect(r("2025年12月28日")).toMatchObject({ date: "2025-12-28" });
    expect(scheduleDates("12月28日", prior, cal)).toEqual(["2025-12-28"]);
  });

  it("offers a leap day only when it was last year", () => {
    expect(resolveDate("2/29", base, { ...cal, today: "2025-01-01" }).previousActual).toBe("2024-02-29");
  });

  it.each(["2/29", "3/3", "12/28の予測", "12/28と前週を比較", "2026/12/28"])(
    "does not substitute another year for %s", text => {
      const result = r(text);
      expect(result.issue).toBeTruthy();
      expect(result.previousActual).toBeUndefined();
      expect(result).toMatchObject(base);
    },
  );

  it("handles year-crossing pairs", () => {
    expect(r("2025/12/31と2026/1/7の比較")).toMatchObject({ date: "2026-01-07", week: true });
    const b: Period = { date: "2025-12-30", forecast: false };
    expect(r("12/31と1/7の比較", b)).toMatchObject({ date: "2026-01-07", week: true });
    expect(r("12/31と1/7の比較")).toMatchObject({ date: "2026-01-07", week: true });
  });
});

it("never treats two forecasts as a comparison against an observed baseline", () => {
  expect(r("6/10と6/17の予測の比較").issue).toBeTruthy();
  expect(r("6/14の実測").issue).toBeTruthy();
});

describe("resolveDate: next-week comparison, paired forecast, bare weekdays", () => {
  const sixth: Period = { date: "2026-06-06", forecast: false };

  it("compares next week using the observed value 7 days after the base", () => {
    expect(r("翌週と比較", sixth)).toEqual({ date: "2026-06-13", forecast: false, explicit: true, week: true });
    expect(r("来週と比べて", sixth)).toMatchObject({ date: "2026-06-13", week: true });
  });
  it("supports explicit dates for next-week comparison", () => {
    expect(r("6/6の翌週と比較")).toEqual({ date: "2026-06-13", forecast: false, explicit: true, week: true });
  });
  it("reports missing next-week actuals", () => {
    expect(r("翌週と比較").issue).toBeTruthy();
  });
  it("keeps previous-week comparison and plain next week as before", () => {
    expect(r("先週と比較")).toEqual({ ...base, explicit: false, week: true });
    expect(r("翌週の予測")).toMatchObject({ date: "2026-06-20", forecast: true, week: false });
  });

  it("resolves forecast-vs-actual comparison without asking and flags it", () => {
    expect(r("予測と実測を比較")).toEqual({ ...base, explicit: true, week: false, pairedForecast: true });
    const x = r("6/10の予測と実測の差");
    expect(x).toMatchObject({ date: "2026-06-10", forecast: false, pairedForecast: true });
    expect(x.issue).toBeUndefined();
  });
  it("still asks for a plain either/or choice", () => {
    const x = r("予測と実測");
    expect(x.issue).toBeTruthy();
    expect(x.pairedForecast).toBeUndefined();
  });

  it("resolves a bare weekday to the latest one on or before the base date", () => {
    expect(r("土曜日")).toMatchObject({ date: "2026-06-13", forecast: false, explicit: true, week: false });
    expect(r("土曜日の売上", { date: "2026-06-10", forecast: false })).toMatchObject({ date: "2026-06-06" });
    expect(r("日曜日")).toMatchObject({ date: "2026-06-07" });
  });
  it("resolves last-week weekday 7 days earlier", () => {
    expect(r("先週の土曜日")).toMatchObject({ date: "2026-06-06", forecast: false, week: false });
  });
  it("does not disturb habitual weekday phrases or explicit dates", () => {
    expect(r("土曜日の平均")).toEqual({ ...base, explicit: false, week: false });
    expect(r("6/10の土曜日")).toMatchObject({ date: "2026-06-10" });
  });
});

it("keeps the selected date for the last four occurrences", () => {
  const older = { date: "2026-06-06", forecast: false };
  expect(r("直近4回の土曜日の平均", older)).toMatchObject(older);
  expect(r("直近の実測", older)).toMatchObject(base);
});
