import { afterEach, expect, it, vi } from "vitest";
import { resolveTurn } from "../../../apps/web/src/conversation/decision.js";

const base = {
  view: "chart", places: [{ locationId: "09", coordinates: [1, 2] }], date: "2026-06-06", forecast: false,
  hour: 12, from: 12, to: 14, metric: "sum", age: 3, all: false, revision: 2,
};
const reply = { version: 2, provider: "decisions", purpose: "read.value", need: "direct", choice: "chart" };

afterEach(() => vi.unstubAllGlobals());

function submit(response, overrides = {}) {
  vi.stubGlobal("fetch", vi.fn(async () => Response.json(response)));
  return resolveTurn({
    text: "やっぱり総曲輪で", base,
    log: [{ query: "以前" }, { query: "6月6日の30代" }, { query: "12〜14時台の合計" }, { query: "手動", manual: true }],
    req: { mode: "component", task: { ...base, places: [{ locationId: "17" }] } },
    phase: "submit", signal: new AbortController().signal, ...overrides,
  });
}

it("projects only selected conditions, not map metadata or manual interactions", async () => {
  await expect(submit(reply)).resolves.toMatchObject({ task: { age: 3, metric: "sum", from: 12, to: 14 } });
  const input = JSON.parse(fetch.mock.calls[0][1].body);
  expect(input).toMatchObject({ version: 2, purpose: "read.value", base: { places: ["09"] },
    history: ["以前", "6月6日の30代", "12〜14時台の合計"],
    candidate: { places: ["17"], date: "2026-06-06", from: 12, to: 14, metric: "sum", age: 3 } });
  expect(input.base).not.toHaveProperty("revision");
});

it("keeps two individual hours distinct when asking for a difference", async () => {
  const task = { ...base, baseline: "pair", slots: [12, 14], metric: "hour" };
  const tool = { name: "timeSeries", operation: "hours" };
  const result = await submit({ ...reply, purpose: "compare.difference", choice: "analysis", need: "hours",
    agent: "bedrock", tool }, { text: "その2時刻の差は？", base: task,
    req: { mode: "agent", task, operation: "hours", slots: task.slots } });
  expect(result).toMatchObject({ tool, operation: "hours", rate: false });
  expect(JSON.parse(fetch.mock.calls[0][1].body).base).toMatchObject({ baseline: "pair", slots: [12, 14] });
});

it("keeps a known purpose while waiting for just the missing condition", async () => {
  const req = { mode: "agent", task: base, issue: "time", question: "何時台まで集計しますか？" };
  await expect(submit({ ...reply, need: "clarify", choice: "clarify", clarifyField: "time", clarifyTime: true },
    { text: "12時から合計で", req })).resolves.toMatchObject({ ...req, purpose: "read.value" });
});

it.each([
  { version: undefined }, { need: "share" }, { purpose: "compare.rate" }, { choice: "compare" },
  { choice: "analysis" }, { metric: "mean" }, { value: 99 }, { tool: { name: "comparePlaces", operation: "compare" } },
])("rejects stale or inconsistent results without retries %j", async invalid => {
  await expect(submit({ ...reply, ...invalid })).rejects.toThrow();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("accepts aggregation on an open range but protects an explicit unit", async () => {
  const response = { ...reply, metric: "mean" };
  const first = { ...base, metric: "hour" };
  await expect(submit(response, { text: "12〜14時台を見せて", base: first })).resolves.toMatchObject({ task: { metric: "mean" } });
  await expect(submit(response, { text: "12〜14時台を見せて", base: { ...base, from: 10 } })).rejects.toThrow();
  await expect(submit(response, { text: "12〜14時台の合計を見せて" })).rejects.toThrow();
});

it("rejects extra instructions, preview actions and unoffered resolutions", async () => {
  const result = { version: 2, provider: "bedrock", choice: "analysis", action: "candidate" };
  await expect(submit(result)).resolves.toMatchObject({ provider: "Amazon Bedrock", task: { places: [{ locationId: "17" }] } });
  await expect(submit({ ...result, action: "h14" })).rejects.toThrow();
  await expect(submit({ ...result, metric: "sum" })).rejects.toThrow();
  await expect(submit(result, { phase: "preview" })).rejects.toThrow();
  expect(JSON.parse(fetch.mock.calls[0][1].body)).not.toHaveProperty("options");
  await expect(submit({ ...result, action: "unavailable" })).resolves.toMatchObject({ issue: "unavailable", task: base });
});

it("preserves the exact local operation after a reviewed conflict", async () => {
  await expect(submit({ version: 2, provider: "bedrock", choice: "analysis", action: "candidate" },
    { text: "通過数の5%を試食用に", req: { mode: "agent", operation: "share", task: base, ratio: 5 } }))
    .resolves.toMatchObject({ operation: "share", ratio: 5, tool: { name: "comparePlaces", operation: "share" } });
});

it("keeps complete questions up to the UTF-8 request limit without dropping the current selection", async () => {
  const log = Array.from({ length: 30 }, (_, i) => ({ query: String(i) + "富山駅".repeat(198) }));
  await submit(reply, { log });
  const body = fetch.mock.calls[0][1].body;
  const input = JSON.parse(body);
  expect(new TextEncoder().encode(body).length).toBeLessThanOrEqual(16384);
  expect(input.history.length).toBeGreaterThan(2);
  expect(input.history).toEqual(log.slice(-input.history.length).map(x => x.query));
  expect(input.base).toMatchObject({ age: 3, places: ["09"], date: "2026-06-06" });
  expect(input.candidate.places).toEqual(["17"]);
  expect(input.text).toBe("やっぱり総曲輪で");
});

it("keeps confirmed context until clear, including older questions across manual changes", async () => {
  const log = [{ query: "マルート前" }, { query: "未収録の条件", issue: "limit" }, { query: "30代" },
    { query: "手動", manual: true }, { query: "13時" }, { query: "14時" }];
  await submit(reply, { log });
  expect(JSON.parse(fetch.mock.calls[0][1].body).history).toEqual(["マルート前", "30代", "13時", "14時"]);
  await submit(reply, { log: [] });
  expect(JSON.parse(fetch.mock.calls[0][1].body).history).toEqual([]);
});
