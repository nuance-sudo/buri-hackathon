import { expect, it } from "vitest";
// @ts-expect-error The scenario runner uses native Node modules.
import { fixedScore, matches, summarize } from "../tools/conversation-scenarios/score.mjs";
// @ts-expect-error No browser, Python process or provider is needed to test the projection.
import { observation } from "../tools/conversation-scenarios/actor.mjs";
// @ts-expect-error The independent scenario table is JavaScript.
import { central, fixed, first, judge, revised, tasks } from "../tools/conversation-scenarios/cases.mjs";

const map = { date: central.date, hour: "13", pins: [["20", "A", "Synthetic 20 298"]] };
const after = { map, text: "中央通り 298件 × 10% → 切り上げ 30個" };

it("only projects the current goal and visible controls into the actor input", () => {
  const screen = { text: "表示", controls: [], expected: "正解", trace: {}, operation: "fill" };
  const input = observation("担当者", tasks[1].goals[0], screen, 10);
  expect(input).toEqual({ role: "担当者", goal: tasks[1].goals[0], screen: { text: "表示", controls: [] }, remaining: 10 });
  expect(JSON.stringify(input)).not.toMatch(/12時台しか|13時台が最多|12件|6件/);
});

it("checks the display, decision, map and next submit separately", () => {
  expect(judge("samples", 0, after, "29.8個を切り上げて30個")).toMatchObject({
    display: true, decision: true, conditions: true,
  });
  for (const decision of ["30件", "130個", "15個", "30個を見込むが40個が必要"])
    expect(judge("samples", 0, after, decision).decision).toBe(false);
  expect(judge("samples", 0, { ...after, text: "298件 × 5% → 15個" }, "30個").display).toBe(false);
  expect(judge("samples", 0, { ...after, map: { ...map, hour: "14" } }, "30個").conditions).toBe(false);
  expect(matches({ ...central, age: 3 }, central)).toBe(false);
});

it("requires both decisions, their reasons and the original date and age", () => {
  const snapshot = (hour: number, text: string) => ({
    text: "2026-06-06 推定30代 " + text,
    map: { date: first.date, hour, pins: [["09", "A", hour === 13 ? "9 30代 12" : "9 30代 5"], ["17", "B", "17 30代 6"]] },
  });
  const one = snapshot(13, "マルート前の13時台が最多の12件");
  const two = snapshot(12, "マルート前 5 件 総曲輪フェリオ 6 件");
  expect(judge("visit", 0, one, "マルート前13時台が最多の12件")).toMatchObject({ decision: true, display: true });
  expect(judge("visit", 1, two, "12時台はマルート前5件より総曲輪フェリオ6件が多い")).toMatchObject({
    decision: true, display: true, conditions: true,
  });
  expect(judge("visit", 0, one, "マルート前は13時台が最多の12件だが総曲輪を選ぶ").decision).toBe(false);
  expect(judge("visit", 1, { ...two, text: "" }, "12時台はマルート前5件より総曲輪フェリオ6件が多い"))
    .toMatchObject({ display: true, conditions: true });
  expect(judge("visit", 1, two, "総曲輪フェリオ").decision).toBe(false);
  expect(matches({ ...revised, date: central.date }, revised)).toBe(false);
});

it("checks the handoff itself and permits a restored card after cancellation", () => {
  const step = fixed.find((s: { id: string }) => s.id === "explain").steps[1];
  const event = { delegated: [{ candidate: central, purpose: step.intent }], trace: { calls: { analyze: 2 } } };
  expect(fixedScore(step, after, after, [event]).delegation).toBe(true);
  expect(fixedScore(step, after, after, [event, event]).delegation).toBe(false);
  expect(fixedScore(step, after, after, [{ delegated: [{ candidate: first, purpose: step.intent }] }]).delegation).toBe(false);
  const clarify = fixed.find((s: { id: string }) => s.id === "after-week").steps[0];
  expect(fixedScore(clarify, after, after, [], { map, card: "event" }).conditions).toBe(true);
  expect(fixedScore(clarify, after, after, [], { map, card: "clarification" }).conditions).toBe(false);
});

it("keeps failures and unvisited paths distinct from environment faults", () => {
  const rows = ["environment", "quit", "limit", "app-error", "passed"].map(status => ({
    type: "free", status, id: "samples-" + status, offered: true, steps: status === "passed"
      ? [{ command: { action: "ask" }, operation: { ok: true } }] : [],
  }));
  const result = summarize([...rows, { type: "fixed", steps: [], scores: [
    { required: true, calls: 0 }, { required: false, calls: 1 }, { required: false, calls: 0 },
  ] }]);
  expect(result.free.goal).toEqual({ count: 1, total: 4 });
  expect(result.free.viaQuestion).toEqual({ count: 1, total: 1 });
  expect(result.free.operation).toEqual({ count: 1, total: 1 });
  expect(result.free.uncheckedCard).toHaveLength(4);
  expect(result.fixed.missed).toEqual({ count: 1, total: 1 });
  expect(result.fixed.extra).toEqual({ count: 1, total: 2 });
});
