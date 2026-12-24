/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from "vitest";
import { localConditionReply } from "../src/conversation/condition-decision.js";
import { routeTurn } from "../src/conversation/router.js";
import { turn, type Turn } from "../src/conversation/contract.js";
import { groundedCandidates } from "../apps/web/src/conversation/candidates.js";
// @ts-expect-error JavaScript conversation engine.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error Synthetic evaluation fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const origin = "https://example.fn.lambda-web.ap-northeast-1.on.aws";
const signal = new AbortController().signal;
const base = { date: "2026-06-13", hour: 8, from: 5, to: 23, age: null, all: false,
  forecast: false, area: null, view: "when", metric: "hour", zoom: 0 } as const;

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function browser(text: string, answer: unknown, { guest = false, phase = "submit", enabled,
  status = 200, legacy = true }: { legacy?: boolean; guest?: boolean; phase?: Turn["phase"]; enabled?: boolean; status?: number } = {}) {
  vi.stubEnv("VITE_LEGACY_ROUTING", String(legacy)).stubEnv("VITE_PUBLIC_SITE", "true").stubEnv("VITE_DIRECT_SPANS", enabled === undefined && !legacy ? undefined : String(enabled ?? true))
    .stubEnv("VITE_CONVERSATION_ORIGIN", origin).stubEnv("VITE_CONVERSATION_CONDITIONS", "false");
  const { resolveTurn } = await import("../apps/web/src/conversation/decision.js");
  const data = fixture();
  const state = { ...base, places: [data.sites[3]] };
  const log = Array.from({ length: 4 }, (_, i) => ({ query: `質問${i}` }));
  const engine = createConversation(data, [data.sites[16], data.sites[19]], []);
  const req = await engine.route(text, state, signal);
  const auth = { guest, token: guest ? "" : "member-token", onUnauthorized: vi.fn() };
  const send = vi.fn(async (_url: string, init: RequestInit) => {
    if (status !== 200) return Response.json(answer, { status });
    const body = JSON.parse(String(init.body));
    return Response.json(body.directSpans ? answer : await routeTurn(turn.parse(body), signal));
  });
  vi.stubGlobal("fetch", send);
  const result = resolveTurn({ auth, base: state, text, log, req, phase, signal, reroute: engine.route });
  return { result, send, auth, state };
}

it("uses the authenticated extraction route once and keeps all unmentioned axes", async () => {
  const { result, send } = await browser("CICの朝8時の通過数は？", {
    purpose: "read.value",
    picks: [{ field: "place", op: "SET", span: "T0_3" }, { field: "time", op: "SET", span: "T4_7", meaning: "hour" }],
  });
  expect(await result).toMatchObject({ provider: "OpenAI Decisions", task: { places: [{ locationId: "12" }], hour: 8 } });
  expect(send).toHaveBeenCalledOnce();
  expect(send.mock.calls[0][0]).toBe(origin + "/conversation");
  const init = send.mock.calls[0][1];
  expect(init.headers).toMatchObject({ authorization: "Bearer member-token" });
  expect(init).toMatchObject({ method: "POST", redirect: "error", credentials: "omit" });
  expect(JSON.parse(String(init.body))).toEqual({
    directSpans: true, phase: "submit", text: "CICの朝8時の通過数は？",
    base: { ...base, places: ["04"] }, history: ["質問1", "質問2", "質問3"],
  });
});

it("keeps the map when a short camera alias is part of a longer different camera name", async () => {
  const text = "南口のロータリー横の観測地点を見せてもらえる？";
  const wrong = await browser(text, { purpose: "read.value", picks: [{ field: "place", op: "SET", span: "T0_2" }] });
  expect(await wrong.result).toMatchObject({ issue: "clarify", task: { places: [{ locationId: "04" }] } });
  expect(wrong.send).toHaveBeenCalledOnce();
  const exact = await browser(text, { purpose: "read.value", picks: [{ field: "place", op: "SET", span: "T0_8" }] });
  expect(await exact.result).toMatchObject({ provider: "OpenAI Decisions", task: { places: [{ locationId: "10" }] } });
  expect(exact.send).toHaveBeenCalledOnce();
});

it("keeps a skipped named camera from producing an answer for the old location", async () => {
  const trial = await browser("CICの朝8時の通過数は？", {
    purpose: "read.value", picks: [{ field: "time", op: "SET", span: "T4_7", meaning: "hour" }],
  });
  expect(await trial.result).toMatchObject({ issue: "clarify", task: { places: [{ locationId: "04" }] } });
  expect(trial.send).toHaveBeenCalledOnce();
});

it("uses the event route for guests and handles unknown selections without a second request", async () => {
  for (const response of [{ ask: true }, { purpose: "read.value", picks: [{ field: "place", op: "SET", span: "T0_99" }] },
    { purpose: "read.value", picks: [{ field: "place", op: "UNKNOWN", span: "T0_3" }] }]) {
    const trial = await browser("CICの通過数", response, { guest: true });
    expect(await trial.result).toMatchObject({ issue: "clarify", task: { places: [{ locationId: "04" }] } });
    expect(trial.send).toHaveBeenCalledOnce();
    expect(trial.send.mock.calls[0][0]).toBe(origin + "/event/conversation");
    expect(trial.send.mock.calls[0][1].headers).not.toHaveProperty("authorization");
  }
});

it("keeps preview and disabled deployments on the existing request protocol", async () => {
  for (const options of [{ phase: "preview" as const }, { enabled: false }]) {
    const { result, send } = await browser("CICの通過数", {}, options);
    await result;
    expect(send).toHaveBeenCalledOnce();
    const body = JSON.parse(String(send.mock.calls[0][1].body));
    expect(body).not.toHaveProperty("directSpans");
    expect(body).toHaveProperty("candidate");
  }
});

it("propagates authentication and quota failures from the extraction endpoint", async () => {
  const unauthorized = await browser("CICの通過数", {}, { status: 401 });
  await expect(unauthorized.result).rejects.toThrow("Conversation unavailable");
  expect(unauthorized.auth.onUnauthorized).toHaveBeenCalledOnce();
  for (const [status, code, name] of [
    [429, "DAILY_USER_LIMIT", "DailyLimit"], [429, "AGENT_EVENT_LIMIT", "AgentEventLimit"], [410, "", "TrialEnded"],
  ] as const) {
    const trial = await browser("CICの通過数", { code }, { status });
    await expect(trial.result).rejects.toMatchObject({ name });
    expect(trial.send).toHaveBeenCalledOnce();
  }
});

it("uses the same deterministic condition decisions and tools as the evaluation route", async () => {
  const state = { ...base, places: ["04"] };
  const cases = [
    { text: "CIC", purpose: "read.value", need: "direct", candidate: { ...state, places: ["12"] } },
    { text: "朝8時", purpose: "read.value", need: "direct", candidate: state },
    { text: "10パーセント", purpose: "derive.proportion", need: "share", candidate: state, ratio: 10 },
    { text: "増減の理由", purpose: "explain.result", need: "explain", candidate: { ...state, view: "event" } },
    { text: "12時から", purpose: "read.value", need: "clarify", candidate: state },
  ];
  for (const fixture of cases) {
    const input = turn.parse({ version: 2, phase: "submit", base: state, history: [], ...fixture });
    input.conditions = groundedCandidates(input);
    const expected = await routeTurn(input, signal, undefined, { review: false, threshold: .8 });
    expect(localConditionReply(input)).toEqual({ ...expected, provider: "decisions" });
  }
});

it("preserves the tram subject when extraction selects only a place and hour", async () => {
  const text = "マリエ富山の18時台の電停の発車予定を見せて";
  const start = text.indexOf("18時台");
  const trial = await browser(text, {
    purpose: "read.value", picks: [
      { field: "place", op: "SET", span: "T0_5" },
      { field: "time", op: "SET", span: `T${start}_${start + 4}`, meaning: "hour" },
    ],
  });
  expect(await trial.result).toMatchObject({
    provider: "OpenAI Decisions", task: { view: "tram", places: [{ locationId: "11" }], hour: 18 },
  });
  expect(trial.send).toHaveBeenCalledOnce();
});

it("preserves local limitations on unobserved customer counts and sales", async () => {
  for (const question of ["マリエ富山の来店人数を教えて", "マリエ富山の売上高を見せて"]) {
    const trial = await browser(question, {
      purpose: "read.value", picks: [{ field: "place", op: "SET", span: "T0_5" }],
    });
    expect(await trial.result).toMatchObject({ issue: "limit", task: { blocked: "sales" } });
    expect(trial.send).toHaveBeenCalledOnce();
  }
});

it("checks a different explicit camera even if the model selected KEEP", async () => {
  const trial = await browser("CICの朝8時の通過数は？", {
    purpose: "read.value", picks: [
      { field: "place", op: "KEEP", span: "T0_3" },
      { field: "time", op: "SET", span: "T4_7", meaning: "hour" },
    ],
  });
  expect(await trial.result).toMatchObject({ issue: "clarify", task: { places: [{ locationId: "04" }] } });
  expect(trial.send).toHaveBeenCalledOnce();
});

it("keeps date-only calendar changes local on public B", async () => {
  const trial = await browser("6月6日", {});
  expect(await trial.result).toMatchObject({
    provider: "日付指定", task: { date: "2026-06-06", hour: 8, places: [{ locationId: "04" }] },
  });
  expect(trial.send).not.toHaveBeenCalled();
});

it("preserves a weather question when the extracted phrase would display ordinary passage counts", async () => {
  const text = "マリエ富山の18時台の天気は？";
  const start = text.indexOf("18時台");
  const trial = await browser(text, {
    purpose: "read.value", picks: [
      { field: "place", op: "SET", span: "T0_5" },
      { field: "time", op: "SET", span: `T${start}_${start + 4}`, meaning: "hour" },
    ],
  });
  expect(await trial.result).toMatchObject({
    provider: "OpenAI Decisions", task: { view: "weather", places: [{ locationId: "11" }], hour: 18 },
  });
  expect(trial.send).toHaveBeenCalledOnce();
});

it("keeps the previous-week comparison when the event card is used without an event query", async () => {
  const { result, send } = await browser("先週土曜に対して今日は何件のプラスですか？", {
    purpose: "compare.difference", picks: [
      { field: "date", op: "SET", span: "T0_4" },
      { field: "time", op: "KEEP", span: "T0_4", meaning: "hour" },
      { field: "baseline", op: "SET", span: "T0_2", meaning: "week" },
    ],
  });
  const answer = await result;
  expect(answer.issue).toBeFalsy();
  expect(answer.task).toMatchObject({ view: "event", baseline: "week", hour: 8, date: "2026-06-13" });
  expect(send).toHaveBeenCalledOnce();
});

it("preserves an explicit area suffix when the chosen name also identifies a camera", async () => {
  const { result } = await browser("富山駅エリアの人通りを見たい", {
    purpose: "read.value", picks: [{ field: "place", op: "SET", span: "T0_3" }],
  });
  expect(await result).toMatchObject({ task: { areaIds: ["1"], view: "compare" } });
});

it.each(["北陸銀行の13時台", "11時と14時の差を比較して", "午後1時から合計で", "時間の指定だけ解除して"])(
  "does not send map operations or incomplete questions: %s", async text => {
    const { result, send } = await browser(text, {}, { legacy: false });
    const resolved = await result;
    expect(send).not.toHaveBeenCalled();
    if (text.includes("から合計")) expect(resolved.issue).toBeTruthy();
    else expect(resolved.issue).toBeFalsy();
  });

it("delegates only on submit and uses the authenticated event endpoint", async () => {
  const text = "今日の人通りが増えた理由は？";
  const preview = await browser(text, {}, { legacy: false, phase: "preview" });
  await preview.result;
  expect(preview.send).not.toHaveBeenCalled();
  const trial = await browser(text, {}, { legacy: false, guest: true });
  await trial.result;
  expect(trial.send).toHaveBeenCalledOnce();
  const [url, init] = trial.send.mock.calls[0];
  expect(url).toBe(origin + "/event/conversation");
  expect(JSON.parse(String(init.body))).toMatchObject({ analysisOnly: true, need: "explain" });
});

it("selects only difficult public submits, then rechecks the chosen hour locally", async () => {
  vi.stubEnv("VITE_SELECTIVE_DECISIONS", undefined);
  const text = "16時で。ごめん、午後5時に変更";
  const pick = { field: "time", op: "SET", meaning: "hour", span: "T9_13" };
  const trial = await browser(text, { purpose: "read.value", picks: [pick] }, { legacy: false });
  expect(await trial.result).toMatchObject({ provider: "OpenAI Decisions", task: { hour: 17 } });
  expect(trial.send).toHaveBeenCalledOnce();
  expect(JSON.parse(String(trial.send.mock.calls[0][1].body))).toMatchObject({ directSpans: true, text });
  for (const answer of [{ ask: true }, { purpose: "read.value", picks: [] },
    { purpose: "read.value", picks: [{ ...pick, span: "T0_3" }] },
    { purpose: "read.value", picks: [{ ...pick, span: "T90_99" }] }]) {
    const bad = await browser(text, answer, { legacy: false, guest: true });
    expect(await bad.result).toMatchObject({ issue: "clarify", task: { hour: 8 } });
    expect(bad.send).toHaveBeenCalledOnce();
  }
});

it("keeps routine requests, missing bounds and previews local in selective mode", async () => {
  vi.stubEnv("VITE_SELECTIVE_DECISIONS", undefined);
  for (const text of ["13時の件数", "12時からの合計", "11時と13時の差は？"]) {
    const trial = await browser(text, {}, { legacy: false });
    await trial.result;
    expect(trial.send).not.toHaveBeenCalled();
  }
  const preview = await browser("16時で。ごめん、午後5時に変更", {}, { legacy: false, phase: "preview" });
  await preview.result;
  expect(preview.send).not.toHaveBeenCalled();
});

it.each([
  ["14時と書いたけど本当は正午でした", "正午", 12],
  ["朝の8時、あ、やはり夕方の5時でお願いします", "5時", 17],
  ["正午と書いたのは間違い、午後2時が正しいです", "午後2時", 14],
  ["16時で。ごめん、午後5時に変更", "5時", 17],
  ["午後3時は取り消して午前9時で", "9時", 9],
] as const)("rechecks corrected clocks in context: %s", async (text, fragment, hour) => {
  vi.stubEnv("VITE_SELECTIVE_DECISIONS", "true");
  const start = text.lastIndexOf(fragment);
  const span = "T" + start + "_" + (start + fragment.length);
  const trial = await browser(text, { purpose: "read.value",
    picks: [{ field: "time", op: "SET", meaning: "hour", span }] }, { legacy: false });
  const resolved = await trial.result;
  expect(resolved).toMatchObject({ provider: "OpenAI Decisions", task: { hour } });
  expect(resolved.issue).toBeFalsy();
  expect(trial.send).toHaveBeenCalledOnce();
});

it.each(["VITE_SELECTIVE_DECISIONS", "VITE_DIRECT_SPANS"])("respects an explicit opt-out via %s", async flag => {
  vi.stubEnv("VITE_SELECTIVE_DECISIONS", flag === "VITE_SELECTIVE_DECISIONS" ? "false" : "true");
  const trial = await browser("16時で。ごめん、午後5時に変更", {}, {
    legacy: false, enabled: flag !== "VITE_DIRECT_SPANS",
  });
  expect((await trial.result).issue).toBeTruthy();
  expect(trial.send).not.toHaveBeenCalled();
});
