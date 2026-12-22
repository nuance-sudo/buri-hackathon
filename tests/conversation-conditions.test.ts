import { afterEach, expect, it, vi } from "vitest";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { STSClient } from "@aws-sdk/client-sts";
import { maxTurnBytes, selection, response, turn, type Turn } from "../src/conversation/contract.js";
import { applyConditions } from "../src/conversation/conditions.js";
import { fixedConditionAnswers } from "../src/conversation/condition-decision.js";
import { decisionRequest, limitCalls, liveModels, parseDecision, reviewRequest } from "../src/conversation/models.js";
import { routeTurn, CallLimit, type Trace } from "../src/conversation/router.js";
import { groundedOptions, applyAutomatic } from "../apps/web/src/conversation/automatic.js";
import { groundedCandidates } from "../apps/web/src/conversation/candidates.js";
// @ts-expect-error The conversation engine is a browser JavaScript module.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error The standalone fixture is a Node.js module.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const base = selection.parse({ view: "when", places: ["09"], age: 3, date: "2026-06-13",
  hour: 15, metric: "hour", from: 5, to: 23, area: null, all: false, zoom: 0 });
const signal = new AbortController().signal;
const makeTurn = (overrides: Partial<Turn> = {}) => {
  const t: Turn = { version: 2, text: "総曲輪の13時から16時までの合計", phase: "submit",
    purpose: "read.value", base, candidate: { ...base, places: ["17"], metric: "sum", from: 13, to: 15, hour: 13 },
    history: [], need: "direct", ...overrides };
  return turn.parse({ ...t, conditions: groundedCandidates(t) });
};
const input = makeTurn();
const config = { threshold: .8, review: true };
function models(t: Turn, confidence = .99) {
  const answers = fixedConditionAnswers(t, confidence);
  const decide = vi.fn(async () => answers);
  const review = vi.fn(async (_: Turn, _signal: AbortSignal, keys: readonly string[]) => {
    const correct = fixedConditionAnswers(t);
    return Object.fromEntries(keys.map(k => [k, correct[k].choice]));
  });
  const resolve = vi.fn(async () => "candidate");
  const analyze = vi.fn(async () => ({ name: "comparePlaces", operation: "share" }));
  return { decide, review, resolve, analyze, answers };
}

afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it("validates the domestic model, account and secret before the paired trial can start", async () => {
  const arn = "arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:synthetic";
  const trial = (id = "jp.amazon.nova-2-lite-v1:0") => liveModels("synthetic", arn, id,
    { decisionLimit: 1, agentLimit: 1, preflight: true });
  const sts = vi.spyOn(STSClient.prototype, "send").mockImplementationOnce(async () => ({ Account: "123456789013" }))
    .mockImplementation(async () => ({ Account: "123456789012" }));
  const read = vi.spyOn(SecretsManagerClient.prototype, "send").mockImplementation(async () => ({ SecretString: "" }));
  await expect(trial("global.amazon.nova-2-lite-v1:0")).rejects.toThrow("approved Japan");
  expect(sts).not.toHaveBeenCalled();
  await expect(trial()).rejects.toThrow("Wrong account");
  expect(read).not.toHaveBeenCalled();
  await expect(trial()).rejects.toThrow("Invalid key format");
  expect(read).toHaveBeenCalledOnce();
});

it("only asks about supplied fields and binds choices by name, including unavailable", () => {
  const { questions } = decisionRequest(input);
  expect(questions.map(q => q.name).sort()).toEqual(["op_metric", "op_place", "op_time", "purpose",
    "value_metric", "value_place", "value_time"]);
  expect(questions.find(q => q.name === "value_time")?.choices.map(x => x.value)).toContain("unavailable");
  const first = fixedConditionAnswers(input);
  const answers = Object.entries(first).map(([name, value]) => ({ type: "choice", name, ...value })).reverse();
  const parse = (data: unknown) => parseDecision({ answers: data }, 2, input);
  expect(parse(answers)).toEqual(first);
  for (const invalid of [answers.slice(1), [...answers, answers[0]], [answers[1], ...answers.slice(1)],
    [{ ...answers[0], name: "unexpected" }, ...answers.slice(1)],
    [{ ...answers[0], choice: "unknown-ID" }, ...answers.slice(1)],
    [{ ...answers[0], confidence: 1.1 }, ...answers.slice(1)]]) expect(() => parse(invalid)).toThrow();
});

it("checks source, extent, identity, bounds, operation and opt-in on both sides", async () => {
  const [a, b] = input.conditions!;
  const c = a.candidates[0];
  for (const malformed of [{ span: [0, 0] }, { span: [0, 599] }, { value: "999" },
    { source: "pending" }, { id: "unavailable" }, { anchors: [c] }])
    expect(turn.safeParse({ ...input, conditions: [{ ...a, candidates: [{ ...c, ...malformed }] }] }).success).toBe(false);
  for (const malformed of [{ phase: "preview" }, { version: undefined }, { conditions: [a, a] },
    { conditions: [a, { ...b, candidates: [{ ...b.candidates[0], id: c.id }] }] },
    { hint: "candidate", options: ["candidate", "unavailable"] }])
    expect(turn.safeParse({ ...input, ...malformed }).success).toBe(false);
  const ok = response.parse(await routeTurn(input, signal));
  expect(applyConditions(input, ok.conditions!)).toEqual(input.candidate);
  for (const changes of [ok.conditions!.slice(1), [...ok.conditions!, ok.conditions![0]],
    ok.conditions!.map((x, i) => i ? x : { ...x, id: "bogus" }),
    ok.conditions!.map((x, i) => i ? x : { ...x, op: "CLEAR" as const })])
    expect(applyConditions(input, changes)).toBeUndefined();
});

it("reviews only uncertain fields together; never resolves after a review", async () => {
  const m = models(input);
  m.answers.op_place.confidence = .8;
  m.answers.value_time.confidence = null;
  const trace = vi.fn<(t: Trace) => void>();
  const reply = await routeTurn(input, signal, m, { ...config, trace });
  const fields = ["op_place", "value_time"];
  expect(m.review).toHaveBeenCalledExactlyOnceWith(input, signal, fields);
  expect(m.resolve).not.toHaveBeenCalled();
  expect(reply.conditions).toHaveLength(3);
  expect(JSON.stringify(trace.mock.calls)).not.toContain("総曲輪");
  const req = reviewRequest(input, "mock", fields);
  const { questions } = JSON.parse(req.messages![0].content![0].text!);
  expect(questions.map((q: { name: string }) => q.name)).toEqual(fields);
  expect(req.toolConfig?.tools?.[0].toolSpec?.inputSchema?.json).toMatchObject({
    additionalProperties: false, required: fields, properties: { op_place: { enum: ["KEEP", "SET", "CLEAR", "UNKNOWN"] } },
  });
});

it("ignores confidence of an unused value and holds all changes if the operation still contradicts the text", async () => {
  const m = models(input);
  m.answers.op_time.choice = "KEEP";
  m.answers.value_time.confidence = 0;
  m.review.mockResolvedValueOnce({ op_time: "KEEP" });
  expect(await routeTurn(input, signal, m, config)).toMatchObject({ choice: "clarify", clarifyField: "time" });
  expect(m.review).toHaveBeenCalledExactlyOnceWith(input, signal, ["op_time"]);
  expect(m.resolve).not.toHaveBeenCalled();
  expect(m.analyze).not.toHaveBeenCalled();
});

it("preserves confirmation when disabled, aborted, over budget or after an invalid review", async () => {
  const m = models(input, .7);
  expect(await routeTurn(input, signal, m, { ...config, review: false })).toMatchObject({ choice: "clarify" });
  await expect(routeTurn(input, AbortSignal.abort(), m, config)).rejects.toMatchObject({ name: "AbortError" });
  await expect(routeTurn(input, signal, limitCalls(m, 1, 0), config)).rejects.toBeInstanceOf(CallLimit);
  expect(m.review).not.toHaveBeenCalled();
  m.review.mockResolvedValueOnce({ op_time: "SET", value_time: "unlisted" });
  expect(await routeTurn(input, signal, m, config)).toMatchObject({ choice: "clarify" });
  expect(m.resolve).not.toHaveBeenCalled();
});

it("keeps the legacy resolution route and never guesses a missing time or attribute", async () => {
  const m = models(input);
  m.resolve.mockResolvedValueOnce("evening");
  const legacy: Turn = { ...input, conditions: undefined, need: "clarify", hint: "time",
    text: "夕方は？", options: ["evening", "unavailable"] };
  expect(await routeTurn(legacy, signal, m)).toMatchObject({ provider: "bedrock", action: "evening" });
  expect(m.decide).not.toHaveBeenCalled();
  for (const hint of ["start", "end", "hour", "attribute"]) {
    const req = { issue: "notice", task: { ...base, places: [{ locationId: "09" }] }, mode: "agent", clarify: hint, q: "12時から合計で" };
    expect(groundedOptions(req)).toBeUndefined();
    expect(turn.safeParse({ ...legacy, conditions: [], hint, options: ["h15", "unavailable"] }).success).toBe(false);
  }
});

async function browser(text: string, override?: (r: Awaited<ReturnType<typeof routeTurn>>) => unknown) {
  type Result = { task: Parameters<typeof applyAutomatic>[2]; action?: string };
  const { resolveTurn } = await vi.importActual<{ resolveTurn: (args: object) => Promise<Result> }>(
    "../apps/web/src/conversation/decision.ts");
  const data = fixture();
  const state = { ...base, places: [data.sites[8]] };
  const engine = createConversation(data, [data.sites[16], data.sites[19]], []);
  const req = await engine.route(text, state, signal);
  let sent: Turn | undefined;
  const fetch = vi.fn(async (_url: string, init: RequestInit) => {
    const body = String(init.body);
    expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(maxTurnBytes);
    sent = turn.parse(JSON.parse(body));
    const r = await routeTurn(sent, signal, models(sent), config);
    return Response.json(override ? override(r) : r);
  });
  vi.stubGlobal("fetch", fetch);
  const log = Array.from({ length: 24 }, (_, i) => ({ query: String(i) + "あ".repeat(590) }));
  const resolved = await resolveTurn({ base: state, log, text, req, phase: "submit", signal, conditionsEnabled: true });
  const result = "action" in resolved && resolved.action
    ? await applyAutomatic(req, resolved.action, state, signal, engine) : resolved;
  return { result, fetch, sent };
}

it("uses a single Decisions request for an evidenced time band, disclosing the actual range", async () => {
  const { result, sent, fetch } = await browser("夕方の合計は？");
  expect(fetch).toHaveBeenCalledOnce();
  expect(sent?.options).toEqual(["evening", "unavailable"]);
  expect(sent?.history.length).toBeLessThan(24);
  expect(sent?.history.at(-1)).toMatch(/^23/);
  expect(result.task).toMatchObject({ age: 3, metric: "sum", from: 16, to: 18 });
  expect(result).toMatchObject({ assumption: expect.stringContaining("16〜18時台") });
});

it("rejects mismatched IDs or a legacy action before committing, and keeps the question on unavailable", async () => {
  for (const override of [(r: Awaited<ReturnType<typeof routeTurn>>) => ({ ...r, conditions: [{ field: "place", op: "SET", id: "bogus" }] }),
    () => ({ version: 2, provider: "bedrock", choice: "analysis", action: "candidate" })]) {
    const { result } = await browser("総曲輪は？", override);
    expect(result).toMatchObject({ issue: "clarify", task: { places: [{ locationId: "09" }], age: 3, hour: 15 } });
  }
  const { result, fetch } = await browser("12時から合計で");
  expect(result).toMatchObject({ issue: "notice", clarify: "end" });
  expect(fetch).not.toHaveBeenCalled();
});

it("does not smuggle an age or time change through a change of place", async () => {
  for (const accidental of [{ age: null }, { hour: 11 }, { date: "2026-06-01" }, { forecast: true }]) {
    const t = makeTurn({ text: "総曲輪は？", candidate: { ...base, places: ["17"], ...accidental } });
    expect(await routeTurn(t, signal, models(t), config)).toMatchObject({ choice: "clarify" });
  }
});

it("asks on a foreign ID and can repair both the operation and missing ID in one review", async () => {
  const m = models(input);
  m.answers.value_time.choice = "bogus";
  expect(await routeTurn(input, signal, m, config)).toMatchObject({ choice: "clarify" });
  expect(m.review).not.toHaveBeenCalled();
  m.answers.op_time.choice = "KEEP";
  m.answers.value_time.choice = "unavailable";
  expect(await routeTurn(input, signal, m, config)).toMatchObject({ need: "direct" });
  expect(m.review).toHaveBeenCalledExactlyOnceWith(input, signal, ["op_time", "value_time"]);
});

it.each(["平均ではなく合計", "合計から平均に変更"])("resolves an explicit correction by ID: %s", async text => {
  const t = makeTurn({ text, candidate: { ...base, metric: "mean" } });
  const spec = t.conditions!.find(s => s.field === "metric")!;
  expect(spec.candidates).toHaveLength(2);
  const m = models(t);
  m.answers.value_metric.choice = spec.candidates[1].id;
  const trace = vi.fn();
  const reply = await routeTurn(t, signal, m, { ...config, trace });
  expect(m.review).toHaveBeenCalledExactlyOnceWith(t, signal, ["value_metric"]);
  const metric = text.startsWith("平均") ? "sum" : "mean";
  expect(applyConditions(t, reply.conditions!)?.metric).toBe(metric);
  expect(trace).toHaveBeenCalledWith(expect.objectContaining({ finalOperation: metric }));
});

it("keeps the same date when asking for the previous week's difference and preserves it in an explanation", async () => {
  const { result } = await browser("一週間前の同時刻より何件多かった？");
  expect(result.task).toMatchObject({ view: "event", date: base.date, baseline: "week", hour: 15, age: 3 });
  const data = fixture();
  const engine = createConversation(data, data.sites.slice(0, 2), []);
  const explanation = await engine.route("この差の原因は？", result.task, signal);
  expect(explanation.task).toMatchObject({ view: "event", baseline: "week", places: [{ locationId: "09" }] });
});
