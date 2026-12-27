import { afterEach, expect, it, vi } from "vitest";
import { traceLayout } from "../apps/web/src/conversation/assist-layout-trace.js";
import type { Layout, LayoutRequest } from "../src/conversation/assist-b.js";
import { testLogRequest, type TestStep } from "../src/conversation/test-log.js";

const request: LayoutRequest = {
  assistB: true, phase: "submit", current: "compare", multiple: false,
  text: "入力途中の質問", answerability: true, responses: "include_clarify",
};
const layout = {
  card: "compare", readiness: "select", showLocation: "hide", showCalendar: "show",
  showTime: "ask", showAge: "hide", showGender: "hide", multiDay: "no",
} as const;
const plan = { operation: "min_gap", view: "bars", text: "通過数の差を比べます。", threshold: null } as const;
const selection = {
  view: "find", places: ["09"], date: "2026-12-24", age: null, area: null,
  all: false, hour: 11, from: 5, to: 23, metric: "hour", zoom: 0,
};
const signal = new AbortController().signal;
afterEach(() => vi.restoreAllMocks());

it("records the validated clarification and analysis plan through the existing log schema", async () => {
  const reply: Layout = { ...layout, answerability: "clarify", generation: { plan } };
  const send = vi.fn(async () => reply);
  const record = vi.fn<(step: Omit<TestStep, "before" | "after">) => void>();
  vi.spyOn(performance, "now").mockReturnValueOnce(1.1).mockReturnValueOnce(39.8);
  expect(await traceLayout(request, signal, send, record)).toBe(reply);
  expect(send).toHaveBeenCalledWith(request, signal);
  expect(record).toHaveBeenCalledOnce();
  const step = record.mock.calls[0][0];
  expect(step).toEqual({
    kind: "submit", operation: "assist.layout", elapsedMs: 39,
    provider: "Decisions+Responses", question: request.text, answer: plan.text,
    routes: [
      "current:compare", "multiple:false", "card:compare", "readiness:select",
      "showLocation:hide", "showCalendar:show", "showTime:ask", "showAge:hide",
      "showGender:hide", "multiDay:no", "answerability:clarify", "generation:plan",
      "operation:min_gap", "view:bars", "threshold:null",
    ],
  });
  const payload = { ...step, before: selection, after: selection };
  expect(testLogRequest.parse({
    action: "append", id: "abcdef123456", startedAt: 1, seq: 1, payload,
  })).toMatchObject({ payload });
});

it("records the eight decisions for B without a fabricated ninth answer", async () => {
  const record = vi.fn();
  await traceLayout({ ...request, answerability: undefined, responses: undefined },
    signal, async () => layout, record);
  expect(record.mock.calls[0][0]).toMatchObject({
    kind: "submit", provider: "Decisions", question: request.text,
    routes: expect.arrayContaining(["generation:none"]),
  });
  expect(JSON.stringify(record.mock.calls)).not.toMatch(/answerability|undefined/);
});

it("redacts email addresses before handing the question to the recorder", async () => {
  const record = vi.fn();
  const input = { ...request, text: "test@example.com の近くは何時が混む？" };
  const send = vi.fn(async () => layout);
  await traceLayout(input, signal, send, record);
  expect(send).toHaveBeenCalledWith(input, signal);
  expect(record.mock.calls[0][0].question).toBe("[非表示] の近くは何時が混む?");
});

it.each(["limit", "unavailable"] as const)("keeps the decisions when generation returns %s", async error => {
  const record = vi.fn();
  const reply: Layout = { ...layout, answerability: "reasoning", generation: { error } };
  expect(await traceLayout(request, signal, async () => reply, record)).toBe(reply);
  expect(record.mock.calls[0][0]).toMatchObject({
    kind: "error", issue: error, routes: expect.arrayContaining(["answerability:reasoning", "generation:" + error]),
  });
  expect(record.mock.calls[0][0]).not.toHaveProperty("question");
});

it("distinguishes cancellation from a failed request without copying exception details", async () => {
  const record = vi.fn();
  const controller = new AbortController();
  const error = Error("private error detail");
  const fail = async () => { throw error; };
  await expect(traceLayout(request, signal, fail, record)).rejects.toBe(error);
  controller.abort();
  await expect(traceLayout(request, controller.signal, fail, record)).rejects.toBe(error);
  expect(record.mock.calls.map(([step]) => step.kind)).toEqual(["error", "cancel"]);
  for (const [step] of record.mock.calls) expect(step).not.toHaveProperty("question");
  expect(JSON.stringify(record.mock.calls)).not.toMatch(/private|入力途中/);
});

it("discards the question when a reply arrives after cancellation", async () => {
  const record = vi.fn();
  const controller = new AbortController();
  await traceLayout(request, controller.signal, async () => {
    controller.abort();
    return layout;
  }, record);
  expect(record.mock.calls[0][0].kind).toBe("cancel");
  expect(record.mock.calls[0][0]).not.toHaveProperty("question");
});

it("preserves the original reply and failure when recording throws", async () => {
  const record = () => { throw Error("recorder"); };
  expect(await traceLayout(request, signal, async () => layout, record)).toBe(layout);
  const error = Error("request");
  await expect(traceLayout(request, signal, async () => { throw error; }, record)).rejects.toBe(error);
});

it("masks quoted draft fragments in the log only, including spaced names", async () => {
  const record = vi.fn();
  const reply: Layout = { ...layout, answerability: "clarify",
    generation: { plan: { ...plan, operation: "clarify", text: "山田太郎さんの店はどこですか？" } } };
  const result = await traceLayout({ ...request, text: "山田 太郎さんの店の前は何時？" },
    signal, async () => reply, record);
  expect(result).toBe(reply);
  expect(record.mock.calls[0][0].answer).toMatch(/^\[非表示\]はどこですか/);
  expect(record.mock.calls[0][0].answer).not.toMatch(/山田|太郎|何時/);
});
