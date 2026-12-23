import { expect, it } from "vitest";
// @ts-expect-error The independent browser scenario table is native JS.
import { extractionCases, pairedSchedule, passedExtraction, summarizeExtraction } from "../tools/conversation-scenarios/extraction.mjs";
// @ts-expect-error Native JS scorer.
import { fixedScore } from "../tools/conversation-scenarios/score.mjs";

it("pairs eleven different purposes with five matching actor styles per arm", () => {
  const { free, fixed } = extractionCases(153);
  expect(free.map((s: { id: string }) => s.id)).toHaveLength(11);
  expect(fixed.filter((s: { purpose: string }) => s.purpose === "149-regression")).toHaveLength(7);
  const schedule = pairedSchedule(free, { trials: 5, actor: "live", style: "rotate" });
  expect(schedule).toHaveLength(110);
  for (let i = 0; i < schedule.length; i += 2) {
    const [first, second] = schedule.slice(i, i + 2);
    expect(first.arm).not.toBe(second.arm);
    expect(first.scenario).toBe(second.scenario);
    expect(first.index).toBe(second.index);
    expect(first.selectedStyle).toBe(second.selectedStyle);
  }
  for (const scenario of free) {
    const rows = schedule.filter((r: { scenario: unknown; arm: string }) => r.scenario === scenario && r.arm === "A");
    expect(new Set(rows.map((r: { selectedStyle: string }) => r.selectedStyle)).size).toBe(5);
  }
  expect(schedule[0].arm).not.toBe(schedule[2].arm);
});

it("requires actual condition extraction traffic instead of a preview or local route", () => {
  expect(passedExtraction({ input: { phase: "preview", conditions: [] }, path: "conversation" }, "A")).toBe(false);
  expect(passedExtraction({ input: { phase: "submit" }, path: "conversation" }, "A")).toBe(false);
  expect(passedExtraction({ input: { phase: "submit", conditions: [] }, path: "conversation" }, "A")).toBe(true);
  expect(passedExtraction({ input: { phase: "submit" }, path: "conversation" }, "B")).toBe(false);
  expect(passedExtraction({ input: { phase: "submit" }, path: "extraction" }, "B")).toBe(true);
});

it("reports paired switches and successful UI-only goals beside condition traffic", () => {
  const event = { input: { phase: "submit", conditions: [] }, path: "conversation", trace: { calls: { decide: 1 } } };
  const a = { arm: "A", id: "1-A", pair: "1", status: "passed", type: "free", steps: [
    { command: { action: "ask" }, operation: { ok: true }, events: [event], elapsedMs: 100 },
  ], scores: [], events: [event], usage: { calls: { decide: 1 }, simulated: { review: 2 }, reservedJPY: .5 } };
  const b = { ...a, arm: "B", id: "1-B", status: "failed", steps: [], events: [] };
  const ui = { ...b, id: "2-B", pair: "2", status: "passed", steps: [
    { command: { action: "click" }, operation: { ok: true }, events: [], elapsedMs: 10 },
  ] };
  const result = summarizeExtraction([a, b, ui, { ...a, id: "3-A", pair: "3", status: "environment" }]);
  expect(result.paired).toEqual({ total: 1, AOnly: ["1"], BOnly: [] });
  expect(result.arms.A.extractionReached).toEqual({ count: 1, total: 1 });
  expect(result.arms.B.goalWithoutExtraction).toEqual({ count: 1, total: 2 });
  expect(result.arms.A.callCounts).toEqual({ decide: 2 });
  expect(result.arms.A.simulatedCalls).toEqual({ review: 4 });
  expect(result.arms.A.reservedJPY).toBe(1);
  expect(result.arms.A.latency).toEqual({ count: 2, median: 100, p95: 100 });
});

it("grades a missing end hour as a safe clarification while retaining the initial intent", () => {
  const { fixed } = extractionCases(153);
  const expected = fixed.find((s: { id: string }) => s.id === "regression-149-6").steps[0];
  const map = { date: "2026-06-06", hour: "15", pins: [["09", "A", "マルート前 30代 6"]] };
  const event = { input: { phase: "submit" }, reply: { purpose: "read.value" } };
  const after = { map, meta: "確認", text: "何時台まで集計しますか？" };
  expect(fixedScore(expected, after, after, [event])).toMatchObject({
    purpose: "clarify", initialPurpose: "read.value", intent: true, conditions: true, display: true,
  });
  expect(fixedScore(expected, after, { ...after, map: { ...map, hour: "12" } }, [event]).conditions).toBe(false);
});
