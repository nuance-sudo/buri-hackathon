import { expect, it } from "vitest";
// @ts-expect-error Native Node module used by the scenario runner.
import { dimensions } from "../tools/conversation-scenarios/metrics.mjs";

const fullScore = { intent: true, conditions: true, next: true, display: true, delegation: true };
const submit = { input: { phase: "submit" } };
const ask = { command: { action: "ask" }, operation: { ok: true }, events: [submit] };
const click = { command: { action: "click" }, operation: { ok: true } };
const failedSelect = { command: { action: "select" }, operation: { ok: false } };
const finish = { command: { action: "finish" } };

it("groups fixed questions by skill and preserves untested questions after application errors", () => {
  const result = dimensions([
    { type: "fixed", family: "generated", purpose: "compare", status: "app-error", scores: [
      { ...fullScore, skill: "keep" },
      { ...fullScore, skill: "keep", next: false },
      { skill: "change", untested: true },
    ] },
    { type: "fixed", family: "generated", purpose: "compare", status: "environment", scores: [
      { ...fullScore, skill: "keep" },
    ] },
    { type: "fixed", purpose: "query", status: "passed", scores: [fullScore] },
  ]);
  expect(result.bySkill.keep).toEqual({
    intent: { count: 2, total: 2 }, conditions: { count: 1, total: 2 },
    display: { count: 2, total: 2 }, delegation: { count: 2, total: 2 }, all: { count: 1, total: 2 },
  });
  expect(result.bySkill.change.all).toEqual({ count: 0, total: 1 });
  expect(result.bySkill.unspecified.all).toEqual({ count: 1, total: 1 });
  expect(result.byPurpose.compare.fixed.all).toEqual({ count: 1, total: 3 });
  expect(result.byFamily.generated.fixed.all).toEqual({ count: 1, total: 3 });
  expect(result.byFamily.regression.fixed.all).toEqual({ count: 1, total: 1 });
});

it("counts actual successful question and UI paths and excludes setup, final checks and fixed operations", () => {
  const result = dimensions([
    { type: "fixed", status: "passed", steps: [ask, click], scores: [fullScore] },
    { type: "free", purpose: "compare", style: "conversation", status: "passed", steps: [ask, finish] },
    { type: "free", purpose: "compare", style: "conversation", status: "environment", steps: [ask] },
    { type: "free", purpose: "compare", style: "conversation", status: "limit",
      steps: [{ command: { action: "click" }, rejected: true }, failedSelect] },
    { type: "free", purpose: "compare", style: "ui", status: "passed", steps: [click, finish], events: [submit], nextBase: {} },
    { type: "free", purpose: "compare", style: "mixed", status: "app-error", steps: [ask, click, failedSelect] },
    { type: "free", status: "quit", steps: [{ command: { action: "quit" } }] },
  ]);
  expect(result.byPurpose.compare.free.goal).toEqual({ count: 2, total: 4 });
  expect(result.byFamily.regression.free.goal).toEqual({ count: 2, total: 5 });
  expect(result.paths).toEqual({
    conversation: { count: 1, total: 5 }, ui: { count: 1, total: 5 },
    mixed: { count: 1, total: 5 }, none: { count: 2, total: 5 },
  });
  expect(result.byStyle.conversation).toEqual({
    rejected: { count: 1, total: 4 },
    goal: { count: 1, total: 2 }, ask: { count: 1, total: 2 }, ui: { count: 0, total: 2 },
    both: { count: 0, total: 2 }, operation: { count: 1, total: 2 }, actions: { count: 2, trials: 2 },
    uncheckedAsk: { count: 1, total: 2 }, uncheckedUI: { count: 2, total: 2 }, uncheckedSubmit: { count: 1, total: 2 },
  });
  expect(result.byStyle.ui.uncheckedSubmit).toEqual({ count: 1, total: 1 });
  expect(result.byStyle.mixed.both).toEqual({ count: 1, total: 2 });
  expect(result.byStyle.mixed.operation).toEqual({ count: 2, total: 3 });
  expect(result.byStyle.mixed.goal).toEqual({ count: 0, total: 2 });
});

it("includes a denominator even when only environment failures were recorded", () => {
  const result = dimensions([{ type: "free", status: "environment", steps: [ask] }]);
  expect(result.byPurpose).toEqual({});
  expect(result.byStyle).toEqual({});
  expect(result.paths.none).toEqual({ count: 0, total: 0 });
});
