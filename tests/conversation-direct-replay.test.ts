import { expect, it, vi } from "vitest";
// @ts-expect-error Evaluation-only JS.
import { extract } from "../tools/conversation-eval/spans.mjs";
// @ts-expect-error Evaluation-only JS.
import { decisionBody, measureBatch } from "../tools/conversation-eval/request-size.mjs";
// @ts-expect-error Browser-independent replay.
import { replay } from "../tools/conversation-eval/replay.mjs";
// @ts-expect-error Browser JS.
import { createConversation } from "../apps/web/src/conversation/conversation.js";
import { calibration } from "../tools/conversation-eval/calibration.js";
import { turn, type Turn } from "../src/conversation/contract.js";
import { decisionRequest } from "../src/conversation/models.js";
import { routeTurn } from "../src/conversation/router.js";

const purpose = decisionRequest({ version: 2 } as Turn).questions[0];
const mode = { purpose, directSpans: true, decisionsOnly: true };

it("checks the committed location even when CIC and the previous site both show 120", async () => {
  const row = calibration.find(x => x.id === "cal-cic-3")!;
  const browser = await vi.importActual("../apps/web/src/conversation/decision.ts");
  const app = { ...browser, createConversation, setTransport: (handler: typeof fetch) => vi.stubGlobal("fetch", handler) };
  const run = (decide?: unknown) => replay(app, row, (body: unknown, signal: AbortSignal) =>
    routeTurn(turn.parse(body), signal, undefined, { analysis: "fixed" }), true, {
    enabled: true, extract: (body: unknown) => extract(body, {}, { ...mode, decide }),
  });
  try {
    const { answer } = await run();
    expect(answer).toEqual(row.expected);
    expect(answer.conditions.site).not.toBe(row.base.site);
    // Insufficient evidence must preserve the original map, even if other fields are usable.
    const incomplete = await run((_: unknown, qs: { name: string }[]) =>
      Object.fromEntries(qs.map(({ name }) => [name, { choice: name === "purpose" ? "read.value" :
        name === "span_place" ? "unavailable" : "none", confidence: 1 }])));
    expect(incomplete.answer.conditions).toEqual(row.base);
    expect(incomplete.answer.clarify).toBeTruthy();
  } finally { vi.unstubAllGlobals(); }
}, 30000);

it("measures the serialized UTF-8 body and rejects excess choices or bytes without truncation", () => {
  const requests: { bytes: number; maxChoices: number; blocked?: string }[] = [];
  const input = { text: "夜7時" };
  const qs = [{ ...purpose, choices: Array.from({length: 255}, (_, i) => ({value: String(i)})) }];
  measureBatch({ requests }, input, qs);
  expect(requests[0].bytes).toBe(Buffer.byteLength(decisionBody(input, qs)));
  qs[0].choices.push({value: "extra"});
  expect(() => measureBatch({ requests }, input, qs)).toThrow("choiceLimit");
  expect(requests[1]).toMatchObject({ maxChoices: 256, blocked: "choiceLimit" });
  expect(qs[0].choices).toHaveLength(256);
  expect(() => measureBatch({ requests }, {text: "日".repeat(50000)}, [purpose])).toThrow("bodyLimit");
  expect(requests[2].blocked).toBe("bodyLimit");
});
