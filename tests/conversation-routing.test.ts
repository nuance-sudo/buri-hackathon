import { expect, it, vi } from "vitest";
import { turn, response, resolvePurpose, selection, type Turn } from "../src/conversation/contract.js";
import { decisionRequest, limitCalls, parseDecision, parseReviewCall, reviewRequest } from "../src/conversation/models.js";
import { parseReview, type Answers, type Choices } from "../src/conversation/review.js";
import { routeTurn, type Models, type Trace } from "../src/conversation/router.js";

const signal = new AbortController().signal;
const base = selection.parse({ places: ["09"], date: "2026-06-13", hour: 13, from: 5, to: 23,
  age: 3, metric: "hour", view: "when", area: null, all: false, zoom: 0 });
const pair: Turn = { version: 2, phase: "submit", base, history: [], text: "12時と14時の差は？",
  need: "hours", slots: [12, 14], candidate: { ...base, hour: 12, baseline: "pair", slots: [12, 14] } };
const sum: Turn = { version: 2, phase: "submit", base, history: [], text: "12〜14時台の合計は？",
  need: "direct", candidate: { ...base, metric: "sum", from: 12, to: 14 } };
const answer = (score: number | null, purpose: Choices["purpose"] = "compare.difference"): Answers => ({
  purpose: { choice: purpose, confidence: score },
  time: { choice: "pair", confidence: 0.99 },
  aggregation: { choice: "unspecified", confidence: 0.1 },
});
const calls = (review: number, analyze: number) => ({ decide: 1, review, analyze });
const tool = { name: "timeSeries", operation: "hours" };

function scenario(first: Answers, patch: unknown = { purpose: "compare.difference" }) {
  const decide = vi.fn(async () => first);
  const review = vi.fn(async () => patch);
  const analyze = vi.fn(async () => tool);
  const models: Models = { decide, review, analyze };
  const trace = vi.fn<(event: Trace) => void>();
  const run = (t: Turn = pair, override = models, threshold = 0.8) =>
    routeTurn(t, signal, override, { threshold, trace, review: true });
  return { run, review, analyze, models, trace, recorded: () => trace.mock.calls[0][0] };
}

it.each([
  ["C01/C08", 0.81, "accept", 0], ["C02", 0.8, "boundary", 1], ["C03", 0.79, "low", 1],
  ["C04", null, "missingConfidence", 1], ["C19", 0.81, "low", 1],
] as const)("%s checks relevant scores before choosing a tool", async (id, score, reason, n) => {
  const s = scenario(answer(score));
  const result = await s.run(pair, s.models, id === "C19" ? 0.85 : 0.8);
  expect(response.parse(result)).toMatchObject({ version: 2, purpose: "compare.difference", tool });
  expect(s.recorded()).toMatchObject({ reason, calls: calls(n, 1), finalOperation: "timeSeries.hours" });
  expect(s.review).toHaveBeenCalledTimes(n);
  if (n) expect(s.review).toHaveBeenCalledWith(pair, signal, ["purpose"]);
  expect(JSON.stringify(s.recorded())).not.toContain(pair.text);
});

it("C05 corrects contradictions before analysis, preserving the first decision for scoring", async () => {
  const s = scenario(answer(0.99, "read.value"));
  expect((await s.run()).purpose).toBe("compare.difference");
  expect(s.recorded()).toMatchObject({ first: answer(0.99, "read.value"), reason: "conflict", calls: calls(1, 1) });
  expect(s.analyze).toHaveBeenCalledWith(expect.objectContaining({ purpose: "compare.difference", slots: [12, 14] }), signal);
});

it("allows review to correct an advice guess only for an explicit time series", async () => {
  const request: Turn = { ...sum, need: "explain", purpose: "explain.result",
    candidate: { ...base, view: "chart" }, text: "マルート前の試食向きの時間帯の通過数の推移" };
  const s = scenario(answer(0.5, "explain.result"), { purpose: "read.series" });
  expect(await s.run(request)).toMatchObject({ choice: "chart", need: "direct", purpose: "read.series" });
  expect(s.recorded().calls).toEqual(calls(1, 0));
  expect(await s.run({ ...request, text: "試食に向いていますか？" })).toMatchObject({ choice: "clarify" });
  expect(s.analyze).not.toHaveBeenCalled();
});

it.each(["time", "aggregation"] as const)("C06/C07 reviews only %s, preserving an explicit sum", async field => {
  const first: Answers = { purpose: { choice: "read.value", confidence: 0.99 },
    time: { choice: "range", confidence: 0.99 }, aggregation: { choice: "sum", confidence: 0.99 } };
  first[field].confidence = 0.6;
  const s = scenario(first, { [field]: first[field].choice });
  expect(await s.run(sum)).toMatchObject({ choice: "when", metric: "sum", need: "direct" });
  expect(s.review).toHaveBeenCalledWith(sum, signal, [field]);
  expect(s.recorded().calls).toEqual(calls(1, 0));
  const wrong = scenario(first, { [field]: field === "time" ? "pair" : "mean" });
  expect(await wrong.run(sum)).toMatchObject({ choice: "clarify", clarifyField: field });
});

it("C09/C10 stops on failures, missing keys or unsolicited values and operations", async () => {
  const timeout = scenario(answer(0.6));
  timeout.review.mockRejectedValueOnce(new Error("timeout"));
  await expect(timeout.run()).rejects.toThrow("timeout");
  expect(timeout.recorded()).toMatchObject({ calls: calls(1, 0), reason: "reviewFailed" });
  for (const patch of [{}, { time: "hour" }, { purpose: "unknown" },
    { purpose: "compare.difference", places: ["17"] }, { purpose: "compare.difference", value: 3 }]) {
    const s = scenario(answer(0.6), patch);
    await expect(s.run()).rejects.toThrow();
    expect(s.recorded()).toMatchObject({ calls: calls(1, 0), reason: "invalidReview" });
  }
});

it("C11 asks exactly one unresolved field after a single batched review", async () => {
  const first = answer(0.7);
  first.time.choice = "range";
  const s = scenario(first, { purpose: "read.value", time: "pair" });
  expect(await s.run()).toMatchObject({ choice: "clarify", clarifyField: "purpose" });
  expect(s.review).toHaveBeenCalledExactlyOnceWith(pair, signal, ["purpose", "time"]);
  expect(s.recorded()).toMatchObject({ calls: calls(1, 0), reason: "unresolved" });
});

it("C12/C13 binds all choices by name and rejects malformed decisions before review", async () => {
  const q = decisionRequest(pair);
  expect(q.questions.map(i => i.name)).toEqual(["purpose", "time", "aggregation"]);
  expect(JSON.parse(q.input)).toEqual({ base, history: [], text: pair.text });
  const answers = Object.entries(answer(0.8)).map(([name, pair]) => ({ type: "choice", name, ...pair }));
  const parse = (first: unknown) => parseDecision({ answers: [answers[2], first, answers[1]] }, 2);
  expect(parse(answers[0])).toEqual(answer(0.8));
  expect(parse({ ...answers[0], confidence: undefined })).toEqual(answer(null));
  for (const extra of [answers[1], { ...answers[0], type: "refusal" }, { ...answers[0], choice: "eval" }])
    expect(() => parse(extra)).toThrow();
  for (const confidence of ["0.8", NaN, Infinity, -1, 1.01, true]) {
    expect(() => parse({ ...answers[0], confidence })).toThrow();
    const s = scenario(answer(0.9));
    s.models.decide = async () => parse({ ...answers[0], confidence });
    await expect(s.run()).rejects.toThrow();
    expect(s.recorded()).toMatchObject({ calls: calls(0, 0), reason: "invalidResponse" });
  }
});

it("C14 rejects the wrong analysis or extra fields after review", async () => {
  for (const invalid of [{ ...tool, operation: "series" }, { ...tool, value: 15 }, [tool, tool]]) {
    const s = scenario(answer(0.9));
    s.models.analyze = async () => invalid;
    await expect(s.run()).rejects.toThrow();
    expect(s.recorded()).toMatchObject({ calls: calls(0, 1), reason: "invalidTool" });
  }
});

it("C15/C20 previews and genuinely missing conditions never invoke a review", async () => {
  const s = scenario(answer(0.1));
  const draft = await s.run({ ...pair, phase: "preview" });
  expect(draft).toMatchObject({ version: 2, choice: "analysis" });
  expect(s.recorded()).toMatchObject({ calls: calls(0, 0), reason: "preview" });
  const ask = scenario(answer(0.99));
  expect(await ask.run({ ...sum, need: "clarify", text: "比較して" })).toMatchObject({ choice: "clarify" });
  expect(ask.recorded()).toMatchObject({ calls: calls(0, 0), reason: "missingSlot" });
});

it("preserves a known purpose while asking for an end time without executing it", async () => {
  const input: Turn = { ...sum, text: "12時から合計で", need: "clarify" };
  const expected = { purpose: "read.value", need: "clarify", choice: "clarify" };
  expect(await routeTurn(input, signal)).toMatchObject(expected);
  expect(resolvePurpose(input, "read.value")).toMatchObject({ purpose: "read.value", need: "clarify" });
  const s = scenario(answer(0.4, "read.value"));
  expect(await s.run(input)).toMatchObject({ ...expected, clarifyField: "time" });
  expect(s.recorded()).toMatchObject({ calls: calls(0, 0), reason: "missingSlot",
    finalPurpose: "read.value", finalOperation: "clarify" });
});

it.each([0, 1])("C17/C18 shares the review and analysis budget (%s remaining)", async budget => {
  const s = scenario(answer(0.5));
  await expect(s.run(pair, limitCalls(s.models, 1, budget))).rejects.toThrow("limit");
  expect(s.recorded()).toMatchObject({ reason: "noBudget", calls: calls(budget, 0) });
  expect(s.review).toHaveBeenCalledTimes(budget);
  expect(s.analyze).not.toHaveBeenCalled();
});

it("does not opt into an extra paid call by default", async () => {
  const s = scenario(answer(0.5));
  vi.stubEnv("CONVERSATION_REVIEW_THRESHOLD", undefined);
  try {
    expect(await routeTurn(pair, signal, s.models)).toMatchObject({ choice: "clarify" });
    expect(s.review).not.toHaveBeenCalled();
    expect(s.analyze).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllEnvs();
  }
});

it("restricts the Bedrock review to the requested choices, without client tool or output hints", () => {
  const req = reviewRequest(sum, "mock", ["aggregation"]);
  const content = JSON.parse(req.messages![0].content![0].text!);
  expect(content).toEqual({ text: sum.text, base, history: [], questions: [decisionRequest(sum).questions[2]] });
  expect(req.toolConfig?.tools?.[0].toolSpec?.inputSchema?.json).toMatchObject({
    required: ["aggregation"], additionalProperties: false,
  });
  const output = (name: string) => parseReviewCall({ stopReason: "tool_use", output: { message: {
    role: "assistant", content: [{ toolUse: { name, toolUseId: "r", input: { aggregation: "sum" } } }],
  } } });
  expect(parseReview(output("review"), ["aggregation"])).toEqual({ aggregation: "sum" });
  expect(() => output("analyze")).toThrow();
});

it("keeps named comparisons and pairs distinct in projected conditions", () => {
  expect(turn.parse(pair)).toEqual(pair);
  expect(selection.safeParse({ ...base, baseline: "pair" }).success).toBe(false);
  expect(selection.safeParse({ ...base, baseline: "week", slots: [12, 14] }).success).toBe(false);
  expect(selection.safeParse({ ...base, baseline: "pair", slots: [12, 12] }).success).toBe(false);
  expect(selection.safeParse({ ...base, baseline: "usual" }).success).toBe(true);
});

it("a reply to a pending end time cannot overwrite the earlier aggregation", async () => {
  const first: Answers = { purpose: { choice: "read.value", confidence: 0.95 },
    time: { choice: "hour", confidence: 0.92 }, aggregation: { choice: "mean", confidence: 0.2 } };
  const s = scenario(first);
  const result = await s.run({ ...sum, text: "14時台まで", history: ["12時から合計で"] });
  expect(result.metric).toBeUndefined();
  expect(s.recorded()).toMatchObject({ finalOperation: "sum", calls: calls(0, 0) });
});

it("re-checks literal and inherited time slots before choosing an operation", async () => {
  for (const input of [pair, { ...pair, text: "何%増えた？", base: pair.candidate }]) {
    const s = scenario(answer(0.99));
    expect(await s.run({ ...input, slots: [14, 12] })).toMatchObject({ choice: "clarify", clarifyField: "time" });
    expect(s.recorded()).toMatchObject({ reason: "missingSlot", calls: calls(0, 0) });
  }
});

it("keeps the source of changed values distinct from an assumed proportion", async () => {
  const comparison = { ...base, view: "event" as const, baseline: "week" as const };
  const prior = { ...pair, base: comparison, candidate: base, slots: undefined, history: ["前週と比較"] };
  for (const text of ["通過数の5%で試食を用意", "20人に1人に試食を配る", "通過数の５パーセントならチラシは何枚？"]) {
    const request = { ...prior, text, need: "share" as const, ratio: 5 };
    expect(await routeTurn(request, signal)).toMatchObject({
      purpose: "derive.proportion", tool: { operation: "share" },
    });
    expect(await routeTurn({ ...request, ratio: 10 }, signal)).toMatchObject({ choice: "clarify" });
  }
  expect(await routeTurn({ ...prior, text: "何％増えた？", need: "rate", candidate: comparison }, signal))
    .toMatchObject({ purpose: "compare.rate", tool: { operation: "rate" } });
});

it("keeps the hourly average when only the interval changes, regardless of a model guess", async () => {
  const first: Answers = { purpose: { choice: "read.value", confidence: 0.95 },
    time: { choice: "range", confidence: 0.92 }, aggregation: { choice: "sum", confidence: 0.99 } };
  const s = scenario(first);
  const original = { ...sum.candidate, metric: "mean" as const };
  const result = await s.run({ ...sum, base: original, text: "11〜14時台なら？",
    candidate: { ...original, from: 11, hour: 11 } });
  expect(result.metric).toBeUndefined();
  expect(s.recorded()).toMatchObject({ finalOperation: "mean", calls: calls(0, 0) });
});

const incomplete: Turn = { ...sum, need: "clarify", text: "12時から合計で", hint: "end",
  options: ["h13", "h14", "unavailable"] };
it("sends only a submitted clarification with bounded options straight to Bedrock", async () => {
  const s = scenario(answer(0.9));
  const resolve = vi.fn(async () => "h14");
  const result = await s.run(turn.parse(incomplete), { ...s.models, resolve });
  expect(response.parse(result)).toEqual({ version: 2, provider: "bedrock", choice: "analysis", action: "h14" });
  expect(s.recorded()).toMatchObject({ reason: "resolve", calls: { decide: 0, review: 1, analyze: 0 } });
  expect(s.models.decide).not.toHaveBeenCalled();
  expect(s.models.analyze).not.toHaveBeenCalled();
  expect(resolve).toHaveBeenCalledOnce();
  expect(response.safeParse({ ...result, tool }).success).toBe(false);
  expect(response.safeParse({ ...result, provider: "decisions" }).success).toBe(false);
  expect((await routeTurn(incomplete, signal)).choice).toBe("clarify");
  for (const change of [{ version: undefined }, { phase: "preview" }, { need: "direct" }, { hint: undefined },
    { options: ["h24", "unavailable"] }, { options: ["h12", "h12", "unavailable"] },
    { options: ["h12", "h14"] }, { options: ["candidate", "unavailable"] }])
    expect(turn.safeParse({ ...incomplete, ...change }).success).toBe(false);
});
it("only uses a second, constrained Bedrock call when review still conflicts with a complete candidate", async () => {
  const request = turn.parse({ ...pair, hint: "candidate", options: ["candidate", "unavailable"] });
  const resolve = vi.fn(async () => "candidate");
  const normal = scenario(answer(0.99));
  expect(await normal.run(request, { ...normal.models, resolve })).toMatchObject({ tool });
  expect(resolve).not.toHaveBeenCalled();
  const mismatch = scenario(answer(0.2), { purpose: "read.value" });
  expect(await mismatch.run(request, { ...mismatch.models, resolve })).toMatchObject({ action: "candidate" });
  expect(mismatch.recorded().calls).toEqual(calls(2, 0));
  expect(resolve).toHaveBeenCalledOnce();
  expect(mismatch.models.analyze).not.toHaveBeenCalled();
  expect(await routeTurn(request, signal, { ...mismatch.models, resolve }, { review: false }))
    .toMatchObject({ action: "candidate" });
  expect(resolve).toHaveBeenCalledTimes(2);
  expect(await routeTurn({ ...request, text: "12時から" }, signal, { ...mismatch.models, resolve }))
    .toMatchObject({ choice: "clarify" });
  expect(resolve).toHaveBeenCalledTimes(2);
});
it("does not retry or execute invalid or cancelled resolutions", async () => {
  const s = scenario(answer(0.5));
  await expect(s.run(incomplete, { ...s.models, resolve: async () => "h15" })).rejects.toThrow();
  const controller = new AbortController();
  await expect(routeTurn(incomplete, controller.signal, { ...s.models,
    resolve: async () => { controller.abort(); return "h14"; } })).rejects.toMatchObject({ name: "AbortError" });
  expect(s.models.decide).not.toHaveBeenCalled();
  expect(s.models.analyze).not.toHaveBeenCalled();
});
