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
    history: ["6月6日の30代", "12〜14時台の合計"],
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
