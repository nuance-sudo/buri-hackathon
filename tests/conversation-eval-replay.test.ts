import { expect, it, vi } from "vitest";
// @ts-expect-error The browser interpreter is a JavaScript module.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
import { turn } from "../src/conversation/contract.js";
import { routeTurn } from "../src/conversation/router.js";
import { examples } from "../tools/conversation-eval/cases.js";
// @ts-expect-error Node runs the evaluator directly as JavaScript.
import { replay } from "../tools/conversation-eval/replay.mjs";

it("sends every v2 question through the model route and scores synthetic evidence, rankings and recommendations", async () => {
  // Load the browser entry point through Vite, with its own web build environment.
  const browser = await vi.importActual("../apps/web/src/conversation/decision.ts");
  const app = { ...browser, createConversation,
    setTransport: (handler: typeof fetch) => vi.stubGlobal("fetch", handler) };
  const checks = new Set(["busiest-site-1", "street-stall-1", "more-passages-1", "two-cameras-2"]);
  try {
    for (const row of examples) {
      const result = await replay(app, row, (body: unknown, signal: AbortSignal) => {
        const t = turn.parse(body);
        expect(t.history).toEqual(row.history);
        return routeTurn(t, signal);
      });
      expect(result.local, row.id).toBe(false);
      if (checks.delete(row.id)) {
        expect(result.answer, row.id).toEqual(row.expected);
      }
    }
    expect(checks.size).toBe(0);
  } finally {
    vi.unstubAllGlobals();
  }
});

it("applies legacy resolve before scoring and keeps the new local clarification uncommitted", async () => {
  const browser = await vi.importActual("../apps/web/src/conversation/decision.ts");
  const { applyAutomatic } = await import("../apps/web/src/conversation/automatic.js");
  const app = { ...browser, createConversation, applyAutomatic,
    setTransport: (handler: typeof fetch) => vi.stubGlobal("fetch", handler) };
  const row = examples.find(x => x.id === "unsupported-band-1")!;
  const resolve = vi.fn(async () => "all");
  const fail = vi.fn(async () => { throw Error("unexpected call"); });
  const send = (body: unknown, signal: AbortSignal) =>
    routeTurn(turn.parse(body), signal, { resolve, decide: fail, analyze: fail });
  try {
    const old = await replay(app, row, send, false, { enabled: false });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(old).toMatchObject({ filled: true, local: false,
      answer: { conditions: { forecast: true, age: null }, clarify: null } });

    const input = vi.fn();
    const next = await replay(app, row, send, false, { enabled: true, input });
    expect(input).toHaveBeenCalledOnce();
    expect(turn.parse(input.mock.calls[0][0])).toMatchObject({ text: row.text, history: row.history });
    expect(next).toMatchObject({ filled: false, local: true, answer: row.expected });
    expect(resolve).toHaveBeenCalledTimes(1);
    expect(fail).not.toHaveBeenCalled();
  } finally {
    vi.unstubAllGlobals();
  }
});
