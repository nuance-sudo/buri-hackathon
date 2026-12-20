import { describe, expect, it, vi } from "vitest";
import { selection, turn, response, reconcile, type Turn } from "../src/conversation/contract.js";
import { readTime } from "../src/conversation/time.js";
import { decisionRequest, parseDecision, parseAgent, agentRequest, limitCalls } from "../src/conversation/models.js";
import { createServer } from "node:http";
import { conversationRequest, routeTurn } from "../src/conversation/router.js";

const base = selection.parse({
  date: "2026-06-13", places: ["09", "17"], hour: 12, from: 12, to: 14, metric: "sum",
  age: 3, view: "compare", area: null, all: false, zoom: 0,
});
const sample: Turn = {
  base, candidate: base, text: "富山駅と総曲輪の30代を12〜14時台の合計で比較",
  phase: "submit", history: [], need: "direct",
};
const signal = new AbortController().signal;
const intent = { view: "compare", time: "range", aggregation: "sum" };

describe("time evidence", () => {
  it.each([
    ["１２時から１４時台", 12, 14], ["12〜14時台", 12, 14], ["午後1時から2時台", 13, 14],
    ["11時から16時台まで", 11, 16], ["11時から16時まで", 11, 15],
    ["正午から午後二時まで", 12, 13], ["12:00〜14:00", 12, 13],
  ])("%s resolves to the inclusive observation slots", (text, from, to) => {
    expect(readTime(text, 11)).toEqual({ kind: "range", from, to });
  });
  it.each(["12時から12時まで", "15時から12時まで", "12:00〜12:00"])("%s is empty or reversed", text => {
    expect(readTime(text, 11).kind).toBe("ask");
  });
  it.each(["昼過ぎ", "0時から", "13時半", "15時〜12時", "25時", "14時と15時と16時", "2時間前"])("%s needs clarification", text => {
    expect(readTime(text, 1).kind).toBe("ask");
  });
  it("fills just the missing boundary and leaves new questions independent", () => {
    expect(readTime("午後二時台まで", 11, "12時から")).toEqual({ kind: "range", from: 12, to: 14 });
    expect(readTime("午後二時まで", 11, "12時から")).toEqual({ kind: "range", from: 12, to: 13 });
    expect(readTime("0時", 11, "14時台まで")).toEqual({ kind: "range", from: 0, to: 14 });
    expect(readTime("0時", 11, "14時まで")).toEqual({ kind: "range", from: 0, to: 13 });
    expect(readTime("9時まで", 11, "12時から").kind).toBe("ask");
    expect(readTime("14時のグラフ", 11, "12時から")).toEqual({ kind: "hour", hour: 14 });
  });
  it("separates a duration from dates, percentages, ranks, hours and relative shifts", () => {
    expect(readTime("6月13日に30代の1位の5％、1時間だけ", 12)).toEqual({ kind: "inherit" });
    expect(readTime("2026-12-19 13時", 12)).toEqual({ kind: "hour", hour: 13 });
    expect(readTime("12/19 13時", 12)).toEqual({ kind: "hour", hour: 13 });
    expect(readTime("午後一時と14時の差", 11)).toEqual({ kind: "pair", slots: [13, 14] });
    expect(readTime("2時間後", 11)).toEqual({ kind: "hour", hour: 13 });
  });
});

describe("map decisions", () => {
  it("keeps area totals on the comparison card without calling a point analysis tool", async () => {
    const candidate = selection.parse({ ...base, areaIds: ["1", "2"], all: true });
    const analyze = vi.fn();
    await routeTurn({ ...sample, candidate, text: "駅前エリアと総曲輪エリアの12〜14時を比較" }, signal, {
      decide: async () => ({ ...intent, view: "analysis" }), analyze,
    });
    expect(analyze).not.toHaveBeenCalled();
    expect(selection.safeParse({ ...candidate, areaIds: ["1", "1"] }).success).toBe(false);
    expect(selection.safeParse({ ...candidate, areaIds: ["3"] }).success).toBe(false);
  });

  it("binds choices by name, not order, and rejects refusals, duplicates and invented components", () => {
    const questions = decisionRequest(sample).questions;
    const answers = questions.map(({ name }) => ({ type: "choice", name, choice: intent[name as keyof typeof intent] }));
    expect(parseDecision({ answers: [...answers].reverse() })).toEqual(intent);
    for (const extra of [{ type: "refusal" }, answers[2], { ...answers[0], choice: "unknown" }]) {
      expect(() => parseDecision({ answers: [extra, ...answers.slice(1)] })).toThrow();
    }
    expect(() => parseDecision({ answers: answers.slice(1) })).toThrow();
  });
  it("does not accept injected commands, unmatched dates, invalid intervals or arbitrary arguments", () => {
    for (const invalid of [{ hour: 26 }, { places: ["09", "09"] }, { from: 18 }, { age: 10 }, { date: "2027-02-29" },
      { zoom: 9 }, { places: ["31"] }, { view: "other" }, { url: "example" }]) {
      expect(selection.safeParse({ ...base, ...invalid }).success).toBe(false);
    }
    expect(response.safeParse({ provider: "fixed", choice: "chart", camera: {} }).success).toBe(false);
    expect(turn.safeParse({ ...sample, need: "share", ratio: 101 }).success).toBe(false);
    expect(turn.safeParse({ ...sample, need: "hours", slots: [12, 25] }).success).toBe(false);
  });
  it("calls the decision service on every turn and the agent only on submitted analysis", async () => {
    const decide = vi.fn(async () => intent);
    const analyze = vi.fn(async () => ({ name: "timeSeries", operation: "best" }));
    const models = { decide, analyze };
    const best: Turn = { ...sample, need: "best", text: "1時間だけ出店するならどこで何時？",
      history: [sample.text] };
    for (const t of [sample, best]) await routeTurn({ ...t, phase: "preview" }, signal, models);
    await routeTurn(sample, signal, models);
    expect(analyze).not.toHaveBeenCalled();
    expect(await routeTurn(best, signal, models)).toMatchObject({ tool: { operation: "best" } });
    await routeTurn(sample, signal, models);
    expect(analyze).toHaveBeenCalledExactlyOnceWith(best, signal);
    expect(decide).toHaveBeenCalledTimes(5);
    const sent = JSON.stringify(agentRequest(best, "mock"));
    expect(sent).toContain(sample.text);
    expect(sent).not.toContain("previous");
    expect(sent).not.toContain("合成地点の比較");
    expect(turn.safeParse({ ...best, previous: "合成地点の比較" }).success).toBe(false);
  });
  it("accepts a completed range while preserving a previously requested mean", async () => {
    const t = { ...sample, text: "14時台まで", history: ["富山駅と総曲輪を12時から平均で比較"],
      candidate: { ...sample.candidate, metric: "mean" as const } };
    const models = { decide: async () => ({ ...intent, time: "hour" }), analyze: vi.fn() };
    expect(await routeTurn(t, signal, models)).toEqual({ provider: "decisions", choice: "compare" });
    expect(await routeTurn({ ...t, history: [] }, signal, models)).toHaveProperty("choice", "clarify");
  });
  it("uses a model aggregate only when the interval is explicit and no aggregate is specified", async () => {
    const models = { decide: async () => ({ ...intent, aggregation: "mean" }), analyze: vi.fn() };
    expect(await routeTurn(sample, signal, models)).not.toHaveProperty("metric");
    expect(await routeTurn({ ...sample, text: "12〜14時台、1時間あたりは？" }, signal, models)).toHaveProperty("metric", "mean");
    expect(await routeTurn({ ...sample, text: "12時と14時を比較" }, signal, models)).toHaveProperty("choice", "clarify");
    expect(models.analyze).not.toHaveBeenCalled();
  });
  it("names the trial sample tool, checks its operation, and keeps open questions flexible", async () => {
    const share: Turn = { ...sample, need: "share", ratio: 5, text: "試食を通過数の5％分用意するなら？" };
    const config = agentRequest(share, "mock").toolConfig;
    expect(config?.toolChoice).toEqual({ tool: { name: "comparePlaces" } });
    expect(config?.tools).toHaveLength(1);
    expect(config?.tools?.[0].toolSpec).toMatchObject({ name: "comparePlaces",
      inputSchema: { json: { properties: { operation: { description: expect.stringContaining('"share"') } } } } });
    const models = { decide: async () => ({ view: "analysis", time: "inherit", aggregation: "unspecified" }),
      analyze: async () => ({ name: "comparePlaces", operation: "compare" }) };
    await expect(routeTurn(share, signal, models)).rejects.toThrow("Unexpected operation");
    const open = agentRequest({ ...sample, need: "explain" }, "mock").toolConfig;
    expect(open?.toolChoice).toEqual({ any: {} });
    expect(open?.tools).toHaveLength(3);
  });
  it("rejects a second tool, invalid arguments and a tool that loses the requested comparison", async () => {
    const toolUse = { toolUseId: "test", name: "comparePlaces", input: { operation: "rate" } };
    const output = (calls: typeof toolUse[]) => parseAgent({ stopReason: "tool_use",
      output: { message: { role: "assistant", content: calls.map(toolUse => ({ toolUse })) } } });
    expect(output([toolUse])).toEqual({ name: "comparePlaces", operation: "rate" });
    expect(() => output([toolUse, toolUse])).toThrow();
    expect(() => output([{ ...toolUse, input: { operation: "write" } }])).toThrow();
    await expect(routeTurn({ ...sample, need: "best" }, signal, {
      decide: async () => intent, analyze: async () => output([toolUse]),
    })).rejects.toThrow("Unexpected operation");
  });
  it("reserves failed calls, respects cancellation and does not retry", async () => {
    const decide = vi.fn(async () => { throw new Error("offline"); });
    const analyze = vi.fn(async () => { throw new Error("timeout"); });
    const models = limitCalls({ decide, analyze }, 1, 1);
    await expect(models.decide(sample, AbortSignal.abort())).rejects.toThrow();
    await expect(models.decide(sample, signal)).rejects.toThrow("offline");
    await expect(models.decide(sample, signal)).rejects.toThrow("limit");
    await expect(models.analyze(sample, signal)).rejects.toThrow("timeout");
    await expect(models.analyze(sample, signal)).rejects.toThrow("limit");
    expect(decide).toHaveBeenCalledTimes(1);
    expect(analyze).toHaveBeenCalledTimes(1);
  });
});

it("only accepts same-origin local JSON and hides provider errors", async () => {
  const decide = vi.fn(async () => { throw new Error("private diagnostic"); });
  const server = createServer((req, res) => {
    void conversationRequest(req, res, { decide, analyze: vi.fn() });
  });
  await new Promise<void>(resolve => server.listen(0, "127.0.0.1", resolve));
  try {
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Missing loopback port");
    const origin = "http://127.0.0.1:" + address.port;
    const send = (body: string, source = origin, type = "application/json") => fetch(origin + "/conversation", {
      method: "POST", headers: { origin: source, "content-type": type }, body,
    });
    const body = JSON.stringify(sample);
    expect((await send(body, "https://example.org")).status).toBe(403);
    expect((await send(body, origin, "text/plain")).status).toBe(403);
    expect((await send("x".repeat(16385))).status).toBe(413);
    expect((await send("{}")).status).toBe(400);
    expect(decide).not.toHaveBeenCalled();
    const rejected = await send(body);
    expect(rejected.status).toBe(503);
    expect(await rejected.json()).toEqual({});
    expect(decide).toHaveBeenCalledOnce();
  } finally {
    server.close();
  }
});

describe("usual weekdays", () => {
  const candidate = selection.parse({ ...base, view: "usual", places: ["17"] });
  const request = { ...sample, candidate, text: "普段の土曜日の平均" };
  it.each(["compare", "event", "analysis", "usual"] as const)("preserves the comparison and sum for %s", async view => {
    const models = { decide: async () => ({ view, time: "inherit", aggregation: "mean" }), analyze: vi.fn() };
    const result = await routeTurn(request, signal, models);
    expect(reconcile(request, result.choice)).toBe("usual");
    expect(result).not.toHaveProperty("metric");
    expect(models.analyze).not.toHaveBeenCalled();
  });
  it("rejects a forecast, a peak, or an unsolicited usual-day display", () => {
    expect(selection.safeParse({ ...candidate, forecast: true }).success).toBe(false);
    expect(selection.safeParse({ ...candidate, metric: "peak" }).success).toBe(false);
    expect(reconcile(sample, "usual")).toBe("compare");
    expect(reconcile(request, "clarify")).toBe("clarify");
  });
});
