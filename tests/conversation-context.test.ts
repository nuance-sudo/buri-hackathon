/// <reference types="vite/client" />
import { afterEach, expect, it, vi } from "vitest";
import { dispatch, dispatchRequest } from "../src/conversation/dispatch.js";
import { resolveTurn } from "../apps/web/src/conversation/decision.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
// @ts-expect-error Browser JS interpreter.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
// @ts-expect-error Synthetic data.
import { fixture } from "../tools/conversation-eval/replay.mjs";

afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function session(ids: number[], choice = "none", fallback = {}) {
  vi.stubEnv("VITE_PUBLIC_SITE", "true").stubEnv("VITE_CONVERSATION_ORIGIN",
    "https://example.fn.lambda-web.ap-northeast-1.on.aws");
  const data = fixture();
  const log = ids.map((id, i) => ({
    query: data.sites[id - 1].displayName,
    result: { ...initialSelection(data.sites, data.calendar.today, data.version, i),
      view: "find" as const, places: [data.sites[id - 1]] },
  }));
  const base = log.at(-1)!.result;
  const decide = vi.fn(async (_input: unknown, _questions: unknown) => ({ operand: { choice } }));
  const interpret = vi.fn(async () => fallback);
  const send = vi.fn(async (_: string, init: RequestInit) => {
    const body = dispatchRequest.parse(JSON.parse(String(init.body)));
    return Response.json(await dispatch(body, decide, interpret));
  });
  vi.stubGlobal("fetch", send);
  const trace = vi.fn();
  async function submit(text: string, phase: "preview" | "submit" = "submit") {
    const engine = createConversation(data, [], log);
    const signal = new AbortController().signal;
    const req = await engine.route(text, base, signal);
    return resolveTurn({ trace, text, req, base, log, signal, phase, reroute: engine.route,
      auth: { token: "test", onUnauthorized: vi.fn() } });
  }
  return { submit, trace, log, send, decide, interpret, base };
}

it("resolves an aligned pair locally and does not mutate the selection", async () => {
  const { submit, send, base } = session([9, 4]);
  const result = await submit("その比較");
  expect(result.task.places.map(p => p.locationId)).toEqual(["09", "04"]);
  expect(base.places).toHaveLength(1);
  expect(send).not.toHaveBeenCalled();
});

it("keeps ambiguous pairs local until the user gives a reference", async () => {
  const { submit, send, decide, interpret } = session([9, 4, 14], "compare_1");
  expect((await submit("その2つを比較")).issue).toBeTruthy();
  await submit("さっきの場所と比較", "preview");
  expect(send).not.toHaveBeenCalled();
  const selected = await submit("さっきの場所と比較");
  expect(selected.task.places.map(p => p.locationId)).toEqual(["04", "14"]);
  expect(send).toHaveBeenCalledOnce();
  expect(decide.mock.calls[0][1]).toMatchObject([{ name: "operand",
    choices: [{ value: "compare_0" }, { value: "compare_1" }, { value: "none" }] }]);
  expect(interpret).not.toHaveBeenCalled();
});

it.each([{ place: 2 }, { place: 0, age: 1 }, {}])("rejects unoffered references %j", async fallback => {
  const { submit, base, interpret } = session([9, 4, 14], "none", fallback);
  const r = await submit("前に見た場所と比較");
  expect(interpret).toHaveBeenCalledOnce();
  expect(r.issue).toBeTruthy();
  expect(r.task).toEqual(base);
});

it("checks index offsets after trimming history to eight turns", async () => {
  const { submit, trace } = session([1, 2, 3, 4, 5, 6, 7, 8, 9], "none", { place: 0 });
  const r = await submit("先ほどの場所と比較");
  expect(r.task.places.map(p => p.locationId)).toEqual(["02", "09"]);
  expect(trace.mock.calls.flat()).toEqual(["compareWith", "interpret", "bedrock", "history.0"]);
});

it("does not select an index on a transport error", async () => {
  const { submit, send, base } = session([9, 4, 14]);
  send.mockRejectedValueOnce(new Error("offline"));
  expect(await submit("さっきの場所と比較")).toMatchObject({ issue: "notice", task: base });
  expect(send).toHaveBeenCalledOnce();
});
