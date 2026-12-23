import { describe, expect, it } from "vitest";
import type { Selection, Turn } from "../src/conversation/contract.js";
import { turn } from "../src/conversation/contract.js";
import { groundedCandidates } from "../apps/web/src/conversation/candidates.js";
// @ts-expect-error Browser interpreter is JavaScript.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error The evaluation fixture is a JavaScript module.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const base: Selection = {
  view: "chart", date: "2026-06-13", forecast: false, hour: 15, from: 5, to: 23, metric: "hour",
  age: 3, places: ["09"], area: null, all: false, zoom: 0,
};
function inspect(text: string, candidate: Partial<Selection> = {}, extra: Partial<Turn> = {}, pending?: string) {
  const t: Turn = {
    version: 2, phase: "submit", text, need: "direct", history: pending ? [pending] : [],
    base, candidate: { ...base, ...candidate }, ...extra,
  };
  const conditions = groundedCandidates(t, pending);
  turn.parse({ ...t, conditions });
  const ids = conditions.flatMap(s => s.candidates.map(c => c.id));
  expect(new Set(ids).size).toBe(ids.length);
  return Object.fromEntries(conditions.map(spec => {
    const c = spec.candidates[0];
    const source = c?.source === "pending" ? pending! : text;
    return [spec.field, c ? [spec.op, c.value, source.slice(...c.span)] : [spec.op]];
  }));
}

describe("condition evidence in the original question", () => {
  it("does not restore an omitted condition from history, or suppress an explicit repeat", () => {
    const history = ["女性の12時", "先週の合計"];
    expect(inspect("そうがわは？", { places: ["17"] }, { history })).toEqual({ place: ["SET", "17", "そうがわ"] });
    expect(inspect("３０代の１５時台", {}, { history })).toEqual({
      age: ["SET", "3", "３０代"], time: ["SET", "h15", "１５時台"],
    });
    expect(inspect("同じ条件で", {}, { history })).toEqual({});
  });

  it("maps the dictionary to camera and district scopes using the same spelling", () => {
    expect(inspect("総曲輪は？", { areaIds: ["2"] }).place).toEqual(["SET", "area:2", "総曲輪"]);
    expect(inspect("総曲輪は？", { places: ["17"] }).place).toEqual(["SET", "17", "総曲輪"]);
    expect(inspect("😺 ｱｰﾊﾞﾝ と ＣＩＣ", { places: ["02", "12"] }).place)
      .toEqual(["SET", "02,12", "ｱｰﾊﾞﾝ と ＣＩＣ"]);
  });

  it.each([
    ["シック", "12"], ["CICビル", "12"], ["南口ロータリー", "10"], ["南口のロータリー横", "10"],
    ["富山駅南口ロータリー", "10"], ["南口", "09"], ["マルート前", "09"],
    ["富山駅南口ロータリー西側（マルート前）", "09"],
    ["富山駅北口（西側）", "03"], ["北口・中央", "04"], ["富山駅北口(東側)", "05"],
  ])("uses the interpreter's own aliases for %s", async (text, expected) => {
    const data = fixture();
    const app = createConversation(data, [data.sites[16], data.sites[19]], []);
    const req = await app.route(text + "の通過数", { ...base, places: [data.sites[8]] }, new AbortController().signal);
    const places = req.task.places.map((p: { locationId: string }) => p.locationId);
    expect(places).toEqual([expected]);
    expect(inspect(text, { places }).place[1]).toBe(expected);
  });

  it("locates independent spans across full-width numbers, spaces and exclusive ends", () => {
    expect(inspect("１３時 から １６時までの通過数の３．５％",
      { from: 13, to: 15, hour: 13, metric: "sum" }, { need: "share", ratio: 3.5 })).toEqual({
      time: ["SET", "range:13-15", "１３時 から １６時まで"], ratio: ["SET", "3.5", "３．５％"],
    });
    expect(inspect("20人に1人なら", {}, { need: "share", ratio: 5 })).toEqual({ ratio: ["SET", "5", "20人に1人"] });
    expect(inspect("1割か2割で", {}, { need: "clarify" })).toEqual({ ratio: ["UNKNOWN"] });
  });

  it("links two independent clock readings to a comparison rather than a range", () => {
    const slots: [number, number] = [13, 16];
    expect(inspect("13時と16時を比較", { baseline: "pair", slots, hour: 13 }, { need: "hours", slots })).toEqual({
      time: ["SET", "pair:13,16", "13時と16時"], baseline: ["SET", "pair", "13時と16時"],
    });
    expect(inspect("13時から16時までの合計", { hour: 13, from: 13, to: 15, metric: "sum" })).toEqual({
      time: ["SET", "range:13-15", "13時から16時まで"], metric: ["SET", "sum", "合計"],
    });
  });

  it.each([
    ["平均じゃなくて合計", ["sum", "mean"]],
    ["合計から平均に", ["mean", "sum"]],
  ])("tracks both mentions when correcting the unit in %s", (text, values) => {
    const t: Turn = { version: 2, phase: "submit", text, history: [], need: "direct",
      base, candidate: { ...base, metric: "mean" } };
    const conditions = groundedCandidates(t);
    turn.parse({ ...t, conditions });
    const options = conditions.find(s => s.field === "metric")!.candidates;
    expect(options.map(c => c.value)).toEqual(values);
    for (const c of options) expect(text.slice(...c.span)).toBe(c.value === "sum" ? "合計" : "平均");
  });

  it.each([
    ["13時から16時までの合計", undefined, ["13時", "16時まで"]],
    ["16時まで", "13時から合計で", ["13時", "16時まで"]],
    ["13時から", "16時までの合計", ["13時", "16時まで"]],
  ] as const)("preserves both time anchors for %s", (text, pending, expected) => {
    const t: Turn = { version: 2, phase: "submit", text, history: pending ? [pending] : [], need: "direct",
      base, candidate: { ...base, hour: 13, from: 13, to: 15, metric: "sum" } };
    const conditions = groundedCandidates(t, pending);
    turn.parse({ ...t, conditions });
    const anchors = conditions.find(c => c.field === "time")?.candidates[0]?.anchors;
    expect(anchors?.map(({ source, span }) => (source === "pending" ? pending! : text).slice(...span))).toEqual(expected);
  });

  it("does not invent the missing end or treat a new request as a continuation", () => {
    const pending = "総曲輪の50代を12時から合計で";
    expect(inspect("12時から合計で", { from: 12, hour: 12, metric: "sum" }, { need: "clarify" }).time)
      .toEqual(["UNKNOWN"]);
    expect(inspect("14時台まで", { places: ["17"], age: 5, from: 12, to: 14, hour: 12, metric: "sum" }, {}, pending))
      .toEqual({ time: ["SET", "range:12-14", "14時台まで"], place: ["SET", "17", "総曲輪"],
        age: ["SET", "5", "50代"], metric: ["SET", "sum", "合計"] });
    expect(inspect("14時のグラフ", { hour: 14 }, { history: [pending] })).toEqual({ time: ["SET", "h14", "14時"] });
  });

  it("separates day totals from explicit dates, age clears and time clears", () => {
    const candidate = { metric: "sum" as const, hour: 5 };
    expect(inspect("1日の合計は？", candidate)).toEqual({
      time: ["SET", "range:5-23", "1日"], metric: ["SET", "sum", "合計"],
    });
    expect(inspect("6月1日の合計", { ...candidate, date: "2026-06-01" })).toEqual({
      date: ["SET", "2026-06-01", "6月1日"], metric: ["SET", "sum", "合計"],
    });
    for (const text of ["年齢関係なく", "性別の絞り込みはもう外して", "女性だけという指定をリセット", "男女合わせて"])
      expect(inspect(text, { age: null })).toEqual({ age: ["CLEAR"] });
    expect(inspect("女性だけという指定をリセットして、３０代で")).toEqual({ age: ["SET", "3", "３０代"] });
    expect(inspect("時間指定だけ外して", candidate)).toEqual({ time: ["CLEAR"] });
    expect(inspect("時間の絞り込みを解除して", candidate)).toEqual({ time: ["CLEAR"] });
    expect(inspect("地図全体を見せて")).toEqual({});
  });

  it("keeps dates, source switches and weeks distinct from hours and durations", () => {
    expect(inspect("6/13の17時の予測", { hour: 17, forecast: true })).toEqual({
      time: ["SET", "h17", "17時"], date: ["SET", "2026-06-13", "6/13"], forecast: ["SET", "true", "予測"],
    });
    expect(inspect("前週と比較", { baseline: "week" })).toEqual({ baseline: ["SET", "week", "前週"] });
    expect(inspect("当日だけの通過数", {}, { base: { ...base, baseline: "week" } })).toEqual({ baseline: ["CLEAR"] });
    expect(inspect("一週間前より多い？", { baseline: "week" })).toEqual({ baseline: ["SET", "week", "一週間前"] });
    expect(inspect("６／１３ １２時", { hour: 12 })).toEqual({
      date: ["SET", "2026-06-13", "６／１３"], time: ["SET", "h12", "１２時"],
    });
    expect(inspect("六月六日の二十時", { date: "2026-06-06", hour: 20 })).toEqual({
      date: ["SET", "2026-06-06", "六月六日"], time: ["SET", "h20", "二十時"],
    });
    expect(inspect("13-16時台", { metric: "sum", from: 13, to: 16, hour: 13 })).toEqual({
      time: ["SET", "range:13-16", "13-16時台"],
    });
    expect(inspect("1時間だけ出店するなら？")).toEqual({});
    expect(inspect("夜7時の人通り", { hour: 19 })).toEqual({ time: ["SET", "h19", "夜7時"] });
    expect(inspect("夕方の六時は？", { hour: 18 })).toEqual({ time: ["SET", "h18", "夕方の六時"] });
    expect(inspect("一時間遅らせて", { hour: 16 })).toEqual({ time: ["SET", "h16", "一時間遅らせ"] });
    expect(inspect("次の時間は？", { hour: 16 })).toEqual({ time: ["SET", "h16", "次の時間"] });
  });
});
