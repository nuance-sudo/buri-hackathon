/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from "vitest";
import { dispatch, dispatchRequest, dispatchReply } from "../src/conversation/dispatch.js";
import { resolveTurn } from "../apps/web/src/conversation/decision.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
// @ts-expect-error Browser conversation engine.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error Offline synthetic map.
import { fixture } from "../tools/conversation-eval/replay.mjs";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function scenario(choice: string, refs?: unknown) {
  vi.stubEnv("VITE_PUBLIC_SITE", "true").stubEnv("VITE_CONVERSATION_ORIGIN",
    "https://example.fn.lambda-web.ap-northeast-1.on.aws");
  const data = fixture();
  const first = { ...initialSelection(data.sites, "2026-06-06", data.version),
    places: [data.sites[7]], hour: 8, view: "when" as const, age: 2 };
  const base = { ...first, date: "2026-06-13", hour: 14, age: 3, places: [data.sites[13]] };
  const log = [{ query: "地下道の8時", result: first }, { query: "市民プラザの14時", result: base }];
  const interpret = vi.fn(async () => refs);
  const send = vi.fn(async (_: string, init: RequestInit) => {
    const body = dispatchRequest.parse(JSON.parse(String(init.body)));
    return Response.json(await dispatch(body, async () => ({ route: { choice } }), interpret));
  });
  vi.stubGlobal("fetch", send);
  async function submit(text: string) {
    const engine = createConversation(data, [data.sites[16], data.sites[19]], log);
    const signal = new AbortController().signal;
    const req = await engine.route(text, base, signal);
    return resolveTurn({ text, req, base, log, signal, phase: "submit", reroute: engine.route,
      auth: { token: "test", onUnauthorized: vi.fn() } });
  }
  return { submit, first, base, send, interpret, log };
}

it("restores only named fields without changing the committed selection", async () => {
  const { submit, first, base, send } = scenario("restore");
  const r = await submit("最初の場所と時間に戻って");
  expect(send).toHaveBeenCalledOnce();
  expect(r.task).toMatchObject({ places: first.places, hour: 8, age: 3, date: base.date });
  expect(base.hour).toBe(14);
});

it("interprets references only through the authorized log indices", async () => {
  const { submit, first, base, interpret } = scenario("interpret", { date: 0, age: 1 });
  const r = await submit("最初の日と今の時刻で、年代は2回目のものを使って");
  expect(interpret).toHaveBeenCalledOnce();
  expect(r.task).toMatchObject({ date: first.date, hour: base.hour, age: 3, places: base.places });
});

it("rejects absent history and does not partially apply a set of references", async () => {
  const { submit, base } = scenario("interpret", { place: 0, age: 6 });
  expect(await submit("最初の場所と2回目の年代にして")).toMatchObject({ issue: "unknown", task: base });
  expect(dispatchReply.safeParse({ route: "restore", refs: { date: 0 } }).success).toBe(false);
  expect(dispatchReply.safeParse({ route: "interpret", refs: { date: "2026-12-18" } }).success).toBe(false);
});

it.each(["reuse", "analyze"])("uses aligned observations for %s", async choice => {
  const { submit, base, first, send } = scenario(choice);
  Object.assign(first, { places: base.places, age: base.age, hour: base.hour });
  const r = await submit(choice === "reuse" ? "両日の8時台の差だけ見せて" : "この差はなぜ？");
  expect(send).toHaveBeenCalledOnce();
  expect(r).toMatchObject({ comparison: { kind: "dates", dates: [first.date, base.date], explain: choice === "analyze" },
    task: { hour: choice === "reuse" ? 8 : 14, age: 3 } });
});

it("does not compare unrelated readings", async () => {
  const { submit } = scenario("reuse");
  expect(await submit("両日の8時台の差だけ見せて")).not.toHaveProperty("comparison.kind", "dates");
});

it("asks only for an unresolved change and keeps the map", async () => {
  const { submit, base } = scenario("clarify");
  expect(await submit("さっきの指定、別のにしたい")).toMatchObject({ issue: "unknown", task: base });
});

it("keeps the normal executor for explicit edits and supports rollback", async () => {
  const { submit, send } = scenario("execute");
  expect((await submit("年代を20代に訂正して")).task.age).toBe(2);
  vi.stubEnv("VITE_DIALOGUE_ROUTING", "false");
  expect((await submit("年代を40代に訂正して")).task.age).toBe(4);
  expect(send).toHaveBeenCalledOnce();
});

it("preserves API quota errors", async () => {
  const { submit, send } = scenario("execute");
  send.mockResolvedValueOnce(Response.json({ code: "DAILY_USER_LIMIT" }, { status: 429 }));
  await expect(submit("年代を20代に訂正して")).rejects.toMatchObject({ name: "DailyLimit" });
});

it("rejects a malformed route and never applies a spurious ranking on transport failure", async () => {
  const { submit, send, base } = scenario("restore");
  send.mockResolvedValueOnce(Response.json({ route: "restore", task: { hour: 22 } }));
  expect(await submit("最初に見た場所と時間に戻って")).toMatchObject({ issue: "unknown", task: base });
  send.mockRejectedValueOnce(new Error("offline"));
  expect(await submit("最初に見た場所と時間に戻って")).toMatchObject({ issue: "unknown", task: base });
});

it("does not let a model rewrite an explicitly retained field", async () => {
  const { submit, base } = scenario("interpret", { place: 0, time: 0 });
  expect(await submit("最初の場所で今の時刻のまま")).toMatchObject({ issue: "unknown", task: base });
});
