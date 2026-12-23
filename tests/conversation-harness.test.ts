import { afterEach, expect, it, vi } from "vitest";
// @ts-expect-error The browser interpreter is a JavaScript module.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
import { turn, type Turn } from "../src/conversation/contract.js";
import { AgentLimit, routeTurn } from "../src/conversation/router.js";
import { analysisKind, analysisPlan, analysisReads, verifyAnalysis, type Sample } from "../src/conversation/analysis.js";
import { fixedStream, runAnalysis, type Trial } from "../src/conversation/harness.mjs";
import { examples } from "../tools/conversation-eval/cases.js";
// @ts-expect-error The Node adapter is JavaScript.
import { replay, fixture } from "../tools/conversation-eval/replay.mjs";

const browser = await vi.importActual<{ resolveTurn: (input: unknown) => Promise<any> }>("../apps/web/src/conversation/decision.ts");
const app = { ...browser, createConversation, setTransport: (f: typeof fetch) => vi.stubGlobal("fetch", f) };
afterEach(() => { vi.unstubAllGlobals(); });
const regression = examples.filter(row => row.split === "holdout" && row.category === "analysis");

it.each(regression)("runs the real Harness with fixed model events for $id", async row => {
  let calls = 0;
  const result = await replay(app, row, async (body: unknown, signal: AbortSignal) => {
    const t = turn.parse(body);
    expect(t.sample, JSON.stringify(t)).toBeDefined();
    return routeTurn(t, signal, undefined, { analysis: "fixed", trace: trace => { calls = trace.calls.analyze; } });
  }, true);
  expect(calls).toBe(2);
  expect(result.answer).toEqual(row.expected);
});

const point = { date: "2026-06-13", hour: 12, from: 12, to: 15, view: "event", metric: "hour",
  places: ["20"], age: 3, area: null, all: false, zoom: 0 } as const;
const why = turn.parse({ version: 2, phase: "submit", text: "なぜ増えた？", history: ["先週と比較"],
  base: point, candidate: point, purpose: "explain.result", need: "explain" });
const data: Sample = { version: "fixture", sites: [
  { id: "20", current: 23, previous: [0, 10, null, 20], hourly: [], departures: null },
], rain: null, priorRain: null, festival: false };
const best: Turn = { ...why, purpose: "rank.order", need: "best", text: "1時間だけ下見するなら？" };

it("distinguishes advice from simple rankings, previews and arithmetic", () => {
  expect(analysisKind(best)).toBe("best");
  expect(analysisKind({ ...best, text: "最多の1時間は？" })).toBeUndefined();
  expect(analysisKind({ ...why, phase: "preview" })).toBeUndefined();
  expect(analysisKind({ ...why, need: "rate" })).toBeUndefined();
  expect(analysisKind({ ...why, text: "要約して" })).toBeUndefined();
  expect(analysisKind({ ...why, candidate: { ...why.candidate, forecast: true } })).toBeUndefined();
});

it("excludes gaps, respects measured zero and ties, and checks snapshot and explanation", () => {
  const reads = analysisReads(why, data);
  expect(reads.week()[0].difference).toBe(23);
  expect(reads.usual()[0]).toMatchObject({ average: 10, validDays: 3 });
  const rank = (hourly: Sample["sites"][0]["hourly"]) =>
    analysisReads(best, { ...data, sites: [{ ...data.sites[0], hourly }] }).hourly();
  expect(rank([0, null, null, 0]).map(x => x.hour)).toEqual([12, 15]);
  expect(rank([null, null, null, null])).toEqual([]);
  const plan = { version: data.version, reads: ["week", "usual", "surroundings"], focus: "rain" } as const;
  expect(() => verifyAnalysis(why, data, { ...plan, reads: [...plan.reads] })).toThrow();
  expect(() => verifyAnalysis(why, data, { version: "old", reads: ["week", "usual"], focus: "unknown" })).toThrow();
});

it("uses separate agents, preserves the budget and stops at malformed or failed steps", async () => {
  const run = (stream: Trial["model"]["stream"], reserve = vi.fn(async () => {})) =>
    runAnalysis(why, data, AbortSignal.timeout(2000), () => {}, { model: { stream, getConfig: () => ({}) }, reserve });
  const reserve = vi.fn(async () => {});
  await expect(run(() => fixedStream(["week"], ""), reserve)).rejects.toThrow();
  expect(reserve).toHaveBeenCalledTimes(3);
  await expect(run(() => fixedStream(["hourly"], ""))).rejects.toThrow();

  await expect(run(() => fixedStream([], "unknown"))).rejects.toThrow();
  const failed = vi.fn(() => { throw Error("HTTP 424"); });
  await expect(run(failed)).rejects.toThrow();
  expect(failed).toHaveBeenCalledOnce();
  const denied = vi.fn(() => fixedStream([], "unknown"));
  await expect(run(denied, vi.fn(async () => { throw Error("budget"); }))).rejects.toThrow();
  expect(denied).not.toHaveBeenCalled();
  await expect(runAnalysis(why, data, AbortSignal.abort(), () => {})).rejects.toThrow();
});

it("reserves after scope validation and before any inference, even if a run later fails", async () => {
  const reserveAgentRun = vi.fn(async () => {});
  const reserve = vi.fn(async () => {});
  const stream = vi.fn(() => fixedStream(["week"], ""));
  const analysis = { model: { stream, getConfig: () => ({}) }, reserve };
  const trace = vi.fn();
  const ask = (sample: Sample) => routeTurn({ ...why, sample }, AbortSignal.timeout(3000), undefined,
    { analysis, reserveAgentRun, trace });
  await expect(ask({ ...data, sites: [] })).rejects.toThrow("Mismatched analysis scope");
  expect(reserveAgentRun).not.toHaveBeenCalled();
  reserveAgentRun.mockRejectedValueOnce(new AgentLimit());
  await expect(ask(data)).rejects.toBeInstanceOf(AgentLimit);
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({ reason: "noBudget",
    calls: { decide: 0, review: 0, analyze: 0 } }));
  expect(reserve).not.toHaveBeenCalled();
  expect(stream).not.toHaveBeenCalled();
  reserveAgentRun.mockClear();
  await expect(ask(data)).rejects.toThrow();
  expect(reserveAgentRun).toHaveBeenCalledOnce();
  expect(reserve).toHaveBeenCalledTimes(3);
});

it("returns from comparison to a chart with the same place, date and age", async () => {
  const data = fixture();
  const log: unknown[] = [];
  const site = data.sites[19];
  let base = { ...point, view: "chart", places: [site], forecast: false };
  const onAnalysis = vi.fn<(input: Turn) => void>();
  app.setTransport(async (_url, init) => {
    const input = turn.parse(JSON.parse(String(init?.body)));
    const result = await routeTurn(input, new AbortController().signal, undefined, { analysis: "fixed", onAnalysis });
    return Response.json(result);
  });
  for (const text of ["前週と比較", "なぜ増えた？", "14時のグラフ"]) {
    const engine = createConversation(data, [data.sites[16], site], log);
    const signal = AbortSignal.timeout(2000);
    const req = await engine.route(text, base, signal);
    const resolved = await browser.resolveTurn({ base, text, log, req, phase: "submit", signal, analysisData: data });
    expect(resolved.issue).toBeFalsy();
    const output = resolved.mode === "agent" ? engine.fallback(resolved, base) : {};
    base = output.mapState ?? resolved.task;
    expect(base).toMatchObject({ places: [site], date: point.date, age: 3 });
    log.push({ query: text, result: base, answer: output, mode: resolved.mode });
  }
  expect(onAnalysis).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
    phase: "submit", text: "なぜ増えた？", purpose: "explain.result", need: "explain",
    candidate: expect.objectContaining({ places: ["20"], date: point.date, age: 3, hour: 12 }),
  }));
  expect(base).toMatchObject({ view: "chart", hour: 14 });
});

it("counts delegated analysis separately from provider calls for ordinary arithmetic", async () => {
  const onAnalysis = vi.fn<(input: Turn) => void>();
  const trace = vi.fn();
  const ask = (input: Turn, models?: Parameters<typeof routeTurn>[2]) =>
    routeTurn(input, AbortSignal.timeout(3000), models, { analysis: "fixed", onAnalysis, trace });
  const share = turn.parse({
    phase: "submit", base: point, candidate: point, history: [], need: "share",
    text: "試食を通過数の5％分用意するなら？", ratio: 5,
  });
  const models = {
    decide: vi.fn(async () => ({ view: "analysis", time: "inherit", aggregation: "unspecified" })),
    analyze: vi.fn(async () => ({ name: "comparePlaces", operation: "share" })),
  };
  expect(await ask(share, models)).toMatchObject({ tool: { operation: "share" } });
  expect(models.analyze).toHaveBeenCalledOnce();
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({ calls: { decide: 1, review: 0, analyze: 1 } }));
  expect(onAnalysis).not.toHaveBeenCalled();

  await ask({ ...why, phase: "preview" });
  expect(onAnalysis).not.toHaveBeenCalled();
  expect(await ask({ ...why, sample: data })).toMatchObject({ analysis: { version: data.version } });
  expect(onAnalysis).toHaveBeenCalledExactlyOnceWith(why);
  expect(trace).toHaveBeenLastCalledWith(expect.objectContaining({ calls: { decide: 0, review: 0, analyze: 2 } }));
});

it("rejects old snapshots and runs only the requested read-only tools per invocation", async () => {
  let pass = 0;
  const reserve = vi.fn(async () => {});
  const trial: Trial = { reserve, model: { getConfig: () => ({}), stream(_messages, options) {
    expect(options?.toolSpecs?.map(tool => tool.name).sort()).toEqual(["surroundings", "usual", "week"]);
    return ++pass === 1 ? fixedStream(["week", "usual", "surroundings"], "") : fixedStream([], "rain");
  } } };
  const rainy = { ...data, rain: 2, priorRain: 0 };
  const [result, other] = await Promise.all([
    runAnalysis(why, rainy, AbortSignal.timeout(3000), () => {}, trial),
    runAnalysis(why, { ...data, version: "other" }, AbortSignal.timeout(3000), () => {}),
  ]);
  expect(result.focus).toBe("rain");
  expect(other.focus).toBe("unknown");
  expect(reserve).toHaveBeenCalledTimes(2);
  expect(() => verifyAnalysis(why, rainy, other)).toThrow();
});

it("never sends observations to a legacy provider or runs extra inference on cancellation", async () => {
  const request = { ...why, sample: data };
  const decide = vi.fn(), analyze = vi.fn();
  await expect(routeTurn(request, new AbortController().signal, { decide, analyze })).rejects.toThrow();
  expect(decide).not.toHaveBeenCalled();
  expect(analyze).not.toHaveBeenCalled();
  const controller = new AbortController();
  const stream = vi.fn(() => fixedStream(["week"], ""));
  await expect(runAnalysis(why, data, controller.signal, () => {}, {
    model: { getConfig: () => ({}), stream }, reserve: async () => controller.abort(),
  })).rejects.toThrow();
  expect(stream).not.toHaveBeenCalled();
});


it("allows ten reads across model turns but refuses an eleventh before execution", async () => {
  const run = (count: number) => {
    let step = 0;
    return runAnalysis(why, data, AbortSignal.timeout(2000), () => {}, {
      reserve: async () => {},
      model: { getConfig: () => ({}), stream: () => {
        step++;
        return fixedStream(step === 1 ? Array(5).fill("week") :
          step === 2 ? Array(count - 5).fill("usual") : [], "unknown");
      } },
    });
  };
  const plan = analysisPlan.parse(await run(10));
  expect(plan.reads).toHaveLength(10);
  await expect(run(11)).rejects.toThrow();
  expect(analysisPlan.safeParse({ ...plan, reads: [...plan.reads, "week"] }).success).toBe(false);
});

it("accepts a weekly comparison alone but still requires support for any explanation", () => {
  const valid = { version: data.version, reads: ["week" as const], focus: "unknown" as const };
  expect(verifyAnalysis(why, data, valid).week()[0].difference).toBe(23);
  expect(() => verifyAnalysis(why, data, { ...valid, reads: ["usual"] })).toThrow();
  expect(() => verifyAnalysis(why, { ...data, festival: true }, { ...valid, focus: "festival" })).toThrow();
});

it("uses the selected stall's peak hour for optional comparisons, not the map clock", async () => {
  const example = regression.find(row => row.id === "street-stall-1")!;
  const result = await replay(app, example, async (body: unknown, signal: AbortSignal) => {
    const t = turn.parse(body);
    const reply = await routeTurn(t, signal, undefined, { analysis: "fixed" });
    const plan = reply.analysis!;
    const reads = verifyAnalysis(t, t.sample!, plan);
    expect(reads.week()).toEqual([{ id: "20", hour: 13, current: 298, before: 253, difference: 45 }]);
    expect(reads.usual()).toEqual([{ id: "20", hour: 13, validDays: 4, average: 253 }]);
    expect(() => verifyAnalysis(t, t.sample!, { ...plan, reads: ["hourly"] })).not.toThrow();
    expect(() => verifyAnalysis(t, t.sample!, { ...plan, reads: ["week"] })).toThrow();
    return reply;
  }, true);
  expect(result.answer).toEqual(example.expected);
});
