import { describe, expect, it } from "vitest";
import { resolveDate } from "../src/conversation/calendar.js";
import { firstObservationHour, readTime } from "../src/conversation/time.js";
// @ts-expect-error The browser interpreter is JavaScript.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error The synthetic browser fixture is JavaScript.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const data = fixture();
const station = data.sites[8], sogawa = data.sites[16];
const base = {
  places: [station], date: data.calendar.latest, forecast: false, age: 3, view: "chart",
  hour: 15, from: 5, to: 23, metric: "hour", area: null, all: false,
};
const mean = { ...base, hour: 12, from: 12, to: 14, metric: "mean" };
const signal = new AbortController().signal;
const engine = (log: unknown[] = []) => createConversation(data, [station, sogawa], log);
const app = engine();

describe("whole observation day and explicit calendar dates", () => {
  const selected = { date: "2026-12-15", forecast: false };
  const calendar = { ...data.calendar, observed: new Set(["2026-12-01", "2026-12-11", selected.date]) };

  it.each(["1日の合計は？", "１日の合計", "一日の合計", "終日の合計", "1日中の合計"])(
    "%s replaces a partial average with the selected day's sum", async text => {
      expect(resolveDate(text, selected, calendar)).toEqual({ ...selected, explicit: false, week: false });
      for (const [date, from] of [["2024-03-31", 0], ["2024-04-01", 5]] as const) {
        expect(readTime(text, 15, undefined, firstObservationHour(date))).toEqual({ kind: "range", from, to: 23 });
      }
      const result = await app.route(text, mean, signal);
      expect(result.issue).toBeFalsy();
      expect(result.task).toMatchObject({ date: base.date, places: [station], age: 3, hour: 5, from: 5, to: 23, metric: "sum" });
      expect(app.read(result.task, station)).toBe(118);
    },
  );

  it.each([
    ["12月1日の合計", "2026-12-01"], ["11日の合計", "2026-12-11"], ["1日に変更", "2026-12-01"],
    ["十二月一日の合計", "2026-12-01"], ["十二月十一日の合計", "2026-12-11"],
  ])(
    "%s changes the date without widening the interval", (text, date) => {
      expect(resolveDate(text, selected, calendar)).toMatchObject({ date, explicit: true });
      expect(readTime(text, 15)).toEqual({ kind: "inherit" });
    },
  );

  it("distinguishes a unit change from a time reset", async () => {
    expect((await app.route("合計で", mean, signal)).task).toMatchObject({ from: 12, to: 14, metric: "sum" });
    expect((await app.route("時間指定だけ外して", mean, signal)).task).toMatchObject({
      from: 5, to: 23, metric: "mean", age: 3, places: [station],
    });
    const area = { ...mean, areaIds: ["1"], all: true, view: "compare" };
    expect((await app.route("1日の合計は？", area, signal)).task).toMatchObject({
      from: 5, to: 23, metric: "sum", age: 3, areaIds: ["1"],
    });
  });
});

describe("only the requested conditions change", () => {
  it("asks what to change after a retraction without a replacement", async () => {
    for (const text of ["さっきの、やっぱり違うかも", "今の間違えた"]) {
      const result = await app.route(text, base, signal);
      expect(result).toMatchObject({ purpose: "clarify", issue: "unknown", task: base });
    }
    expect((await app.route("さっきの、やっぱり14時で", base, signal)).task.hour).toBe(14);
  });

  it.each([
    ["夜7時", 19], ["夕方の六時台", 18], ["夜20時", 20], ["午後8時", 20], ["午前9時", 9],
    ["1時間遅らせて", 16], ["二時間早めて", 13],
  ] as const)("resolves the explicit clock or shift in %s", async (text, hour) => {
    const req = await app.route(text, base, signal);
    expect(req.issue).toBeFalsy();
    expect(req.task).toMatchObject({ hour, age: 3, date: base.date, places: [station] });
  });

  it("handles dates with both scripts, two explicit clocks and out-of-window shifts", async () => {
    for (const text of ["六月六日の二十時", "6月6日の夜8時台"]) {
      expect((await app.route(text, base, signal)).task).toMatchObject({ hour: 20, date: "2026-06-06", age: 3 });
    }
    const morning = await app.route("今朝8時", { ...base, date: "2026-06-06" }, signal);
    expect(morning.task).toMatchObject({ hour: 8, date: data.calendar.today, age: 3 });
    expect(readTime("夕方6時と夜8時を比較", 15)).toEqual({ kind: "pair", slots: [18, 20] });
    expect(readTime("夜7時から9時まで", 15)).toEqual({ kind: "range", from: 19, to: 20 });
    expect(readTime("1時間遅らせて", 23).kind).toBe("ask");
    expect(readTime("1時間早めて", 5, undefined, 5).kind).toBe("ask");
    expect(readTime("夜の通過数", 15).kind).toBe("ask");
    expect(readTime("夜1時", 15).kind).toBe("ask");
    expect(readTime("1時間だけ出店", 15).kind).toBe("inherit");
  });

  it.each(["性別の絞り込みはもう外して", "男女合わせた通過数に戻して", "女性だけという指定をリセット"])(
    "removes the selected attribute in %s", async text => {
      const req = await app.route(text, { ...base, age: 9 }, signal);
      expect(req.issue).toBeFalsy();
      expect(req.task).toMatchObject({ places: [station], hour: 15, age: null });
    },
  );

  it("respects a replacement label and does not confuse a change of scope with an attribute reset", async () => {
    expect((await app.route("女性の指定を外して30代で", { ...base, age: 9 }, signal)).task.age).toBe(3);
    expect((await app.route("地図全体を表示して", base, signal)).task.age).toBe(3);
    expect((await app.route("時間の絞り込みはもう外して", base, signal)).task)
      .toMatchObject({ age: 3, metric: "sum", from: 5, to: 23 });
    const corrected = await app.route("南口ロータリーに場所を訂正", mean, signal);
    expect(corrected.task).toMatchObject({ places: [data.sites[9]], metric: "mean", from: 12, to: 14 });
    const point = await app.route("エリアの合計からマリエ富山の地点に切り替えて",
      { ...base, view: "compare", areaIds: ["1"], all: true }, signal);
    expect(point.task).toMatchObject({ places: [data.sites[10]], hour: 15, metric: "hour" });
    expect(point.task.areaIds).toBeUndefined();
  });

  it("preserves the selected hour across a window reset and a site change", async () => {
    const changed = await app.route("総曲輪は？", { ...base, hour: 17 }, signal);
    expect(changed.task).toMatchObject({ places: [sogawa], hour: 17, age: 3 });
    const reset = await app.route("時間指定だけ外して", base, signal);
    const history = [{ query: "富山駅の30代の15時", result: base }, { query: "時間指定だけ外して", result: reset.task }];
    const next = await engine(history).route("総曲輪は？", reset.task, signal);
    expect(next.task).toMatchObject({ places: [sogawa], age: 3, hour: 15, from: 5, to: 23, metric: "sum" });
  });

  it("clears only age on a single hour or a two-clock comparison", async () => {
    expect((await app.route("年齢関係なく", base, signal)).task).toMatchObject({ places: [station], hour: 15, age: null });
    const pair = await app.route("13時と16時を比較", base, signal);
    expect(pair.task).toMatchObject({ slots: [13, 16], baseline: "pair", metric: "hour", age: 3 });
    expect((await app.route("年齢関係なく", pair.task, signal)).task).toMatchObject({
      slots: [13, 16], baseline: "pair", metric: "hour", age: null,
    });
    const range = await app.route("13時から16時までの合計", pair.task, signal);
    expect(range.task).toMatchObject({ from: 13, to: 15, metric: "sum", baseline: null, age: 3 });
    expect(range.task.slots).toBeUndefined();
  });

  it("only a short answer to the active question receives its original evidence", async () => {
    const query = "総曲輪の５０代を１２時から合計で";
    const req = await app.route(query, base, signal);
    expect(req).toMatchObject({ issue: "notice", clarify: "end" });
    const pending = engine([{ query, result: base, resume: req.task, issue: req.issue, clarify: req.clarify }]);
    expect(await pending.route("14時台まで", base, signal)).toMatchObject({
      pending: query, task: { places: [sogawa], age: 5, from: 12, to: 14, metric: "sum" },
    });
    for (const text of ["14時のグラフ", "合計で"]) {
      const next = await pending.route(text, base, signal);
      expect(next.pending).toBeUndefined();
      expect(next.task).toMatchObject({ places: [station], age: 3 });
    }
    const manual = await pending.route("14時台まで", { ...base, hour: 17 }, signal);
    expect(manual.pending).toBeUndefined();
    expect(manual.clarify).toBe("start");
  });
});
