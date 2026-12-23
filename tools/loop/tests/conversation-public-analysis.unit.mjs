import { afterEach, expect, it, vi } from "vitest";
import { resolveTurn } from "../../../apps/web/src/conversation/decision.js";
import { fixture } from "../../conversation-eval/replay.mjs";

const version = "toyama-0123456789abcdef";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

function submit({ publicSite = true, mode = "nova", synthetic = false, dataVersion = version,
  phase = "submit", provideData = true, stale = false, oldReply = false } = {}) {
  vi.stubEnv("VITE_PUBLIC_SITE", String(publicSite));
  vi.stubEnv("VITE_STRANDS_ANALYSIS", mode);
  // Use a valid Tokyo endpoint shape, but intercept all sends.
  vi.stubEnv("VITE_CONVERSATION_ORIGIN", "https://test.ab.lambda-web.ap-northeast-1.on.aws");
  const data = { ...fixture(), synthetic, version: dataVersion };
  const base = {
    view: "event", baseline: "week", places: [data.sites[19]], date: "2026-06-13",
    forecast: false, hour: 13, from: 13, to: 14, metric: "hour", age: null, all: false,
  };
  vi.stubGlobal("fetch", vi.fn(async (_url, init) => {
    const input = JSON.parse(init.body);
    if (stale) return Response.json({ code: "VERSION_CHANGED" }, { status: 409 });
    return Response.json({
      version: 2, provider: "decisions", choice: "analysis", purpose: "explain.result", need: "explain",
      ...(phase === "submit" && {
        agent: "bedrock", tool: { name: "comparePlaces", operation: "compare" },
        ...(input.sample && {
          analysis: { version: oldReply ? "toyama-aaaaaaaaaaaaaaaa" : input.sample.version,
            reads: ["week"], focus: "unknown" },
        }),
      }),
    });
  }));
  return resolveTurn({
    text: "なぜ増えた？", base, log: [], req: { mode: "agent", task: base, operation: "explain" },
    phase, signal: new AbortController().signal, analysisData: provideData ? data : undefined,
    auth: { token: "synthetic", onUnauthorized() {} },
  });
}

const sent = () => JSON.parse(fetch.mock.calls[0][1].body);

it("sends only projected observations from a valid public snapshot and verifies the returned plan", async () => {
  await expect(submit()).resolves.toMatchObject({
    provider: "OpenAI Decisions · Strands",
    analysis: { focus: "unknown", week: [{ id: "20", current: 298, before: 253, difference: 45 }] },
  });
  expect(sent().sample).toEqual({
    version, sites: [{ id: "20", current: 298, previous: [253, 253, 253, 253], hourly: [], departures: null }],
    rain: null, priorRain: null, festival: false,
  });
});

it.each([
  { mode: "fixed" }, { mode: "" }, { synthetic: true }, { dataVersion: null },
  { dataVersion: "" }, { dataVersion: "toyama-0123456789ABCDEF" }, { dataVersion: "toyama-0123456789abcdef0" },
  { dataVersion: "toyama-0123456789abcdef\n" }, { dataVersion: "synthetic-ja-1" }, { phase: "preview" },
  { publicSite: false }, { publicSite: false, synthetic: true }, { provideData: false, mode: "" },
  { publicSite: false, synthetic: true, mode: "" }, { publicSite: false, synthetic: true, mode: "unknown" },
])("omits the public sample for %j", async overrides => {
  await submit(overrides);
  expect(sent()).not.toHaveProperty("sample");
});

it("still accepts explicit synthetic fixed trials", async () => {
  await submit({ publicSite: false, mode: "fixed", synthetic: true, dataVersion: "synthetic-ja-1" });
  expect(sent().sample.version).toBe("synthetic-ja-1");
});

it("rejects a stale analysis response with no extra send", async () => {
  await expect(submit({ oldReply: true })).rejects.toThrow("Stale analysis");
  expect(fetch).toHaveBeenCalledOnce();
});

it("requests a map refresh on a stale submission without retrying", async () => {
  await expect(submit({ stale: true })).rejects.toMatchObject({ name: "SnapshotChanged" });
  expect(fetch).toHaveBeenCalledOnce();
});
