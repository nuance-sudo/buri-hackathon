import { describe, expect, it } from "vitest";
import { computeProportion, parseProportion } from "../src/conversation/proportion.js";
// @ts-expect-error The browser conversation interpreter is a JavaScript module.
import { createConversation } from "../apps/web/src/conversation/conversation.js";

const current = "2026-06-13", previous = "2026-06-06";
const sites = Array.from({ length: 27 }, (_, i) => ({
  locationId: String(i + 1).padStart(2, "0"), areaId: i < 13 ? "1" : "2", displayName: "Synthetic " + (i + 1),
}));
const [mall, square, market] = [sites[8], sites[16], sites[19]];
const initial = {
  places: [square, market], date: current, forecast: false, hour: 11, from: 5, to: 23,
  metric: "hour", age: null, view: "home", all: false,
};
const signal = new AbortController().signal;

function conversation(log: unknown[] = []) {
  const records: Record<string, number[]> = {
    [current]: [16, 16, 16, 16, 16], [previous]: [14, 14, 14, 14, 15],
    "2026-05-30": [12, 12, 12, 12, 12], "2026-05-23": [10, 10, 10, 10, 10], "2026-05-16": [0, 10, 10, 10, 10],
  };
  const days = new Map(Object.entries(records).map(([date, values]) => [date, {
    hasAttributes: true,
    observe(site: typeof square, hour: number, age: number | null) {
      if (site === market && hour === 13 && age === null) return date === current ? 298 : 253;
      if (site === market && hour === 15) return null;
      if (site === square && age === 5) return values[hour - 11] ?? null;
      if (age === 3) return site === mall ? [3, 5, 12, 8][hour - 11] ?? 6 : 6;
      return date === current ? 120 : 100;
    },
  }]));
  const predictions = new Map([[current, {
    sites: sites.map(s => ({ ...s, predictions: { latest: Array(24).fill(233.86) } })),
  }]]);
  return createConversation({
    sites, days, measured: days, predictions, ensure: async () => undefined, weatherByDate: new Map(),
    calendar: { today: current, latest: current, observed: new Set(days.keys()), predicted: new Set(predictions.keys()) },
  }, initial.places, log);
}

const app = conversation();
const week = { ...initial, places: [market], hour: 13, view: "event", baseline: "week" };
const filtered = { ...initial, places: [mall], hour: 13, age: 3, view: "filter" };
const range = { ...filtered, from: 12, to: 14, hour: 12, metric: "sum", view: "when" };
const pair = { ...filtered, hour: 12, slots: [12, 13], baseline: "pair", view: "chart" };

describe("proportion and comparison are independent intents", () => {
  it.each([
    ["I01 通過数の5%で試食を用意", 15, "個"],
    ["I02 試食を通過数の5%分", 15, "個"],
    ["I03 20人に1人に試食を配る", 15, "個"],
    ["I04 通過数の５パーセントに相当する案内チラシは何枚必要？", 15, "枚"],
    ["I08 通過数のうち0%がアンケートに回答すると仮定したら、回答見込みは？", 0, "件"],
    ["I09 通過数のうち100%がアンケートに回答すると仮定したら、回答見込みは？", 298, "件"],
    ["I28 通過数の2.5%は何件相当？ 端数はそのままで", 7.45, "件"],
  ] as const)("%s", async (question, value, outputUnit) => {
    const req = await app.route(question.slice(4), week, signal);
    expect(req).toMatchObject({ purpose: "derive.proportion", operation: "share", task: { baseline: null } });
    const result = app.computeReply(req);
    expect(result.proportion).toMatchObject({ rows: [{ base: 298, value }], parameters: { outputUnit } });
    expect(result.advice).toContain("仮定");
    expect(app.computeReply({ ...req, ratio: 10 }).proportion.parameters.factor).toBe(0.1);
    expect(req.task).not.toHaveProperty("ratio");
  });

  it("I05–07 uses only the previous result's output parameters, never a stale purpose", async () => {
    const inputs = await app.route("5%なら？", week, signal);
    expect(inputs).toMatchObject({ clarify: "intent", purpose: "clarify", pendingRatio: 5 });
    const rate = await app.resolveChoiceRequest(inputs, "rate", week, signal);
    const share = await app.resolveChoiceRequest(inputs, "share", week, signal);
    expect(app.fallback(rate, week).body).toContain("17.8％増");
    expect(app.fallback(share, week).proportion.rows[0].value).toBe(14.9);
    const req = await app.route("通過数の5%で試食を用意", week, signal);
    const answer = app.computeReply(req);
    const follow = conversation([{ query: req.q, result: req.task, answer }]);
    const corrected = await follow.route("10%なら？", req.task, signal);
    expect(follow.computeReply(corrected).proportion.rows[0].value).toBe(30);
    expect(await app.route("何%増えた？", week, signal)).toMatchObject({ purpose: "compare.rate", operation: "rate" });
  });

  it.each(["通過数の-5%分", "通過数の101%分", "0件に1件を回答と仮定", "1割と2割で試算",
    "通過数のマイナス５％分", "通過数の1e5%", "通過数の1.2.5%"])(
    "I10–12 rejects invalid or ambiguous factors (%s)", async question => {
      expect(await app.route(question, week, signal)).toMatchObject({ clarify: "factor", purpose: "derive.proportion" });
    },
  );

  it("respects zero, missing values and integer rounding at the decimal boundary", async () => {
    const parsed = parseProportion("チラシを1.1%分");
    if (parsed?.kind !== "valid") throw Error();
    expect(computeProportion(1000, parsed.ratio, parsed.parameters)).toBe(11);
    expect(computeProportion(0, parsed.ratio, parsed.parameters)).toBe(0);
    expect(computeProportion(null, parsed.ratio, parsed.parameters)).toBeNull();
    const missing = await app.route("15時の通過数の5%分", week, signal);
    expect(app.computeReply(missing)).toMatchObject({ issue: "missing" });
  });
});

describe("selection patches reuse only compatible committed conditions", () => {
  it.each([
    ["12〜14時台の合計は？", 12, 14, 25],
    ["11時から14時までの合計", 11, 13, 20],
    ["11時から14時台までの合計", 11, 14, 28],
  ] as const)("I14/17/18 observes the requested boundary: %s", async (question, from, to, value) => {
    const req = await app.route(question, filtered, signal);
    expect(req).toMatchObject({ purpose: "read.value", task: { from, to, metric: "sum", age: 3 } });
    expect(app.read(req.task, mall)).toBe(value);
  });

  it("I13/15/29/30 retains pair direction, requires a subject for proportions and accepts only offered hours", async () => {
    const diff = await app.route("12時と14時を比較", filtered, signal);
    expect(diff).toMatchObject({ purpose: "compare.difference", task: { slots: [12, 14], baseline: "pair" } });
    expect(app.computeReply(diff).body).toContain("+3件");
    const rate = await app.route("何％増えた？", pair, signal);
    expect(app.computeReply(rate).body).toContain("140％増");
    const unresolved = await app.route("通過数の5%は何件相当？", pair, signal);
    expect(unresolved).toMatchObject({ clarify: "hour", pendingSlots: [12, 13] });
    await expect(app.resolveChoiceRequest(unresolved, 14, pair, signal)).rejects.toThrow();
    for (const resolved of [
      await app.resolveChoiceRequest(unresolved, 13, pair, signal),
      await app.route("13時台の通過数の5%は何件相当？", pair, signal),
    ]) {
      expect(resolved.task).toMatchObject({ hour: 13, baseline: null });
      expect(app.computeReply(resolved).proportion.rows[0].value).toBe(0.6);
    }
  });

  it("I16 completes only the requested boundary, without borrowing from an unrelated pending question", async () => {
    const unresolved = await app.route("12時から合計で", filtered, signal);
    expect(unresolved).toMatchObject({ issue: "notice", clarify: "end", task: { from: 12 } });
    await expect(app.resolveChoiceRequest(unresolved, 10, filtered, signal)).rejects.toThrow();
    const resolved = await app.resolveChoiceRequest(unresolved, 14, filtered, signal);
    expect(app.read(resolved.task, mall)).toBe(25);
    const prompt = await app.route("総曲輪の50代を12時から合計で", filtered, signal);
    const fresh = conversation([{ query: prompt.q, result: filtered, resume: prompt.task, issue: "notice" }]);
    const next = await fresh.route("14時のグラフを見せて", filtered, signal);
    expect(next.task).toMatchObject({ places: [mall], age: 3, hour: 14, metric: "hour" });
  });

  it("I19/20 and K09 distinguish ordinary days from the previous week without losing units", async () => {
    const selection = { ...range, places: [square], from: 11, to: 15, hour: 11, age: 5 };
    const usual = await app.route("普段の土曜日の平均と比較", selection, signal);
    expect(usual.task).toMatchObject({ metric: "sum", baseline: "usual" });
    expect(app.usualAnswer(usual.task).table.rows[0]).toContain("+24.75件");
    const lastWeek = await app.route("前週の同じ時間帯との差は？", usual.task, signal);
    expect(lastWeek.task).toMatchObject({ metric: "sum", baseline: "week" });
    expect(app.compareDays(lastWeek.task, square)).toMatchObject({ now: 80, before: 71, diff: 9 });
  });

  it("I21/22/23 distinguish a point correction from a district correction", async () => {
    const a = await app.route("やっぱり総曲輪で", { ...filtered, hour: 17 }, signal);
    expect(a.task).toMatchObject({ places: [square], hour: 17, age: 3 });
    const area = { ...initial, view: "compare", areaIds: ["1"], hour: 17 };
    const b = await app.route("やっぱり総曲輪で", area, signal);
    expect(b.task).toMatchObject({ areaIds: ["2"], hour: 17 });
    expect(app.areaAnswer(b.task).table.rows[0][2]).toBe("1,680件");
    expect(await app.route("このエリアで5%分の試食を用意", area, signal)).toMatchObject({ clarify: "place" });
  });

  it("changes the aggregation for a proportion without repeating the interval", async () => {
    const mean = await app.route("平均に直し、その5%でチラシ", range, signal);
    expect(mean.task).toMatchObject({ metric: "mean", from: 12, to: 14 });
    expect(app.computeReply(mean).proportion.rows[0].value).toBe(1);
    const sum = await app.route("合計の5%でチラシ", mean.task, signal);
    expect(sum.task).toMatchObject({ metric: "sum", from: 12, to: 14 });
    expect(app.computeReply(sum).proportion.rows[0].value).toBe(2);
  });

  it.each(["20人に1人に試食を配る", "5%で試食を用意"])(
    "asks for a site instead of using the hidden one after an area total (%s)", async question => {
      const { task: area } = await app.route("富山駅エリアの17時台の合計", week, signal);
      expect(area).toMatchObject({ areaIds: ["1"], hour: 17 });
      expect(await app.route(question, area, signal)).toMatchObject({ clarify: "place", purpose: "derive.proportion" });
      const explicit = await app.route("マルート前で" + question, area, signal);
      expect(explicit).toMatchObject({ operation: "share", task: { places: [mall] } });
      expect(explicit.task.areaIds).toBeUndefined();
    },
  );

  it("I24/25/26/27 checks the missing basis or unavailable attributes and uses only issued predictions", async () => {
    const noBasis = await app.route("何％増えた？", { ...filtered, age: null }, signal);
    expect(noBasis.clarify).toBe("rate");
    const explicit = await app.route("6/13のマルート前17時の予測をグラフで", { ...filtered, age: null }, signal);
    expect(explicit).toMatchObject({ purpose: "read.series", task: { forecast: true, hour: 17, age: null } });
    expect(app.read(explicit.task, mall)).toBe(234);
    const ask = await app.route("6/13の同じ30代の予測をグラフで見せて", filtered, signal);
    expect(ask).toMatchObject({ issue: "notice", clarify: "attribute", purpose: "read.series" });
    const all = await app.resolveChoiceRequest(ask, "all", filtered, signal);
    expect(all).toMatchObject({ purpose: "read.series", task: { forecast: true, hour: 13, age: null, view: "chart" } });
    expect((await app.route("14時のグラフを見せて", filtered, signal)).task).toMatchObject({ hour: 14, age: 3, view: "chart" });
  });

  it("S21/S22 makes the same question depend on the active selection, then only defaults after clear", async () => {
    const q = "6月13日の17時台、総曲輪フェリオの人流は？";
    const active = await app.route(q, filtered, signal);
    const cleared = await app.route(q, initial, signal);
    expect(active.task).toMatchObject({ places: [square], hour: 17, age: 3 });
    expect(cleared.task).toMatchObject({ places: [square], hour: 17, age: null });
    expect(app.read(active.task, square)).toBe(6);
    expect(app.read(cleared.task, square)).toBe(120);
  });

  it.each(["時間の絞り込みを解除して", "時間帯だけクリア", "時刻指定なしで", "全時間帯で"])(
    "resets only the requested field in %s", async text => {
      const result = await app.route(text, { ...range, date: previous, metric: "mean" }, signal);
      expect(result.task).toMatchObject({ places: [mall], date: previous, age: 3, from: 5, to: 23, metric: "mean" });
      const group = await app.route("年代だけクリア", result.task, signal);
      expect(group.task).toMatchObject({ places: [mall], date: previous, age: null, from: 5, to: 23, metric: "mean" });
    },
  );

  it("applies the same rule to time, date, metric, interval and comparison basis", async () => {
    const base = { ...range, metric: "mean" };
    const changed = await app.route("6月6日の総曲輪は？", base, signal);
    expect(changed.task).toMatchObject({ places: [square], date: previous, age: 3, from: 12, to: 14, metric: "mean" });
    const resized = await app.route("11〜14時台なら？", changed.task, signal);
    expect(resized.task).toMatchObject({ places: [square], date: previous, age: 3, from: 11, to: 14, metric: "mean" });
    const time = await app.route("17時台で", resized.task, signal);
    expect(time.task).toMatchObject({ places: [square], date: previous, age: 3, hour: 17, metric: "hour" });
    const clearAge = await app.route("全年代で", time.task, signal);
    expect(clearAge.task).toMatchObject({ places: [square], date: previous, age: null, hour: 17, metric: "hour" });
    const compared = await app.route("やっぱり総曲輪で", week, signal);
    expect(compared.task).toMatchObject({ places: [square], hour: 13, baseline: "week" });
  });

  it("updates one place during a previous-week or usual-day comparison without resetting other fields", async () => {
    const point = await app.route("6/6 総曲輪 14時 30代", initial, signal);
    expect(point.task).toMatchObject({ places: [square], date: previous, age: 3, hour: 14 });
    for (const [prompt, baseline] of [["先週と比較", "week"], ["普段と比較", "usual"]]) {
      const compared = await app.route(prompt, point.task, signal);
      const changed = await app.route("富山駅は？", compared.task, signal);
      expect(changed.task).toMatchObject({ places: [mall], date: previous, age: 3, hour: 14, baseline });
      expect(changed.task.areaIds).toBeUndefined();
      const ageOff = await app.route("年代の指定を解除して", changed.task, signal);
      expect(ageOff.task).toMatchObject({ places: [mall], date: previous, age: null, hour: 14, baseline });
    }
    const changed = await app.route("富山駅は？", point.task, signal);
    expect(changed.task).toMatchObject({ places: [mall], date: previous, age: 3, hour: 14, baseline: null });
    const newPair = await app.route("総曲輪は？", pair, signal);
    expect(newPair.task).toMatchObject({ places: [square], age: 3, slots: [12, 13], baseline: "pair" });
  });

  it("distinguishes switching the source from comparing the sources", async () => {
    const source = { ...filtered, hour: 17, age: null };
    const predicted = await app.route("実測から予測の時系列へ切り替え", source, signal);
    expect(predicted).toMatchObject({ purpose: "read.series", task: { forecast: true, hour: 17, date: current } });
    const actual = await app.route("予測から実測のグラフに戻して", predicted.task, signal);
    expect(actual).toMatchObject({ purpose: "read.series", task: { forecast: false, hour: 17, date: current } });
    const unissued = await app.route("実測から予測のグラフへ切り替え", { ...source, date: previous }, signal);
    expect(unissued.issue).toBe("notice");
    expect(unissued.notice).toContain("未発行");
    expect((await app.route("実測と予測の差", source, signal)).comparison.kind).toBe("forecast");
    expect((await app.route("実測と予測", source, signal)).issue).toBe("notice");
  });

  it("retains an average's unit and computes from the unrounded base", async () => {
    const req = await app.route("通過数の5%は何件相当？", { ...range, metric: "mean" }, signal);
    const answer = app.computeReply(req);
    expect(answer.proportion).toMatchObject({ unit: "件/時", rows: [{ base: 25 / 3 }] });
    expect(answer.proportion.rows[0].value).toBeCloseTo(25 / 60);
    expect(answer.table.rows[0].at(-1)).toContain("件/時");
  });

  it("K07 asks before removing an explicit age from a timetable request", async () => {
    const req = await app.route("マルート前で30代の14時の発車予定を教えて", filtered, signal);
    expect(req).toMatchObject({ issue: "notice", clarify: "attribute", task: { age: 3, view: "tram" } });
    const all = await app.resolveChoiceRequest(req, "all", filtered, signal);
    expect(all.task).toMatchObject({ age: null, hour: 14, places: [mall], view: "tram" });
    expect(filtered.age).toBe(3);
  });

  it("retains a pair across compatible date changes and a weekly comparison across areas", async () => {
    const moved = await app.route("6/6は？", pair, signal);
    expect(moved.task).toMatchObject({ date: previous, age: 3, slots: [12, 13], baseline: "pair" });
    expect(app.condition(moved.task)).toContain("12時台と13時台");
    const a = await app.route("富山駅周辺の17時を前週と比較", initial, signal);
    expect(a.task).toMatchObject({ areaIds: ["1"], hour: 17, baseline: "week" });
    const b = await app.route("やっぱり総曲輪で", a.task, signal);
    expect(b.task).toMatchObject({ areaIds: ["2"], hour: 17, baseline: "week" });
    expect(b.comparison).toMatchObject({ kind: "dates", dates: [previous, current] });
  });
});
