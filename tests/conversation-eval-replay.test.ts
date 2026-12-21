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
