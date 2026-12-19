import type { IncomingMessage, ServerResponse } from "node:http";
import { decision, expectedTool, reconcile, toolCall, turn } from "./contract.js";
import { intent, interpret } from "./interpret.js";
import type { Turn } from "./contract.js";

export interface Models {
  decide(input: Turn, signal: AbortSignal): Promise<unknown>;
  analyze(input: Turn, signal: AbortSignal): Promise<unknown>;
}

export async function routeTurn(t: Turn, signal: AbortSignal, models?: Models) {
  const fixed = t.need === "direct" ? t.candidate.view : t.need === "clarify" ? "clarify" : "analysis";
  const picked = models ? interpret(t, intent.parse(await models.decide(t, signal))) : { choice: decision.parse(fixed) };
  signal.throwIfAborted();
  const result = { provider: models ? "decisions" : "fixed", ...picked };
  if (t.phase === "preview" || reconcile(t, picked.choice) !== "analysis") return result;
  const expected = expectedTool(t);
  const tool = models ? toolCall.parse(await models.analyze(t, signal)) : expected;
  signal.throwIfAborted();
  if (tool.name !== expected.name || tool.operation !== expected.operation) throw new Error("Unexpected operation");
  return { ...result, agent: models ? "bedrock" : "fixed", tool };
}

// Only the local web server registers this handler. Do not expose a paid proxy via CORS.
export async function conversationRequest(req: IncomingMessage, res: ServerResponse, models?: Models) {
  const reply = (status: number, body: unknown = {}) =>
    res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));
  if (req.method !== "POST") return reply(405);
  const host = req.headers.host;
  if (req.headers["content-type"] !== "application/json" || req.headers.origin !== "http://" + host ||
      !["127.0.0.1", "localhost"].some(h => host === h + ":" + req.socket.localPort)) return reply(403);
  const controller = new AbortController();
  res.once("close", () => controller.abort());
  try {
    const chunks: Buffer[] = [];
    let size = 0;
    for await (const chunk of req) {
      size += chunk.length;
      if (size > 16384) return reply(413);
      chunks.push(chunk);
    }
    const parsed = turn.safeParse(JSON.parse(Buffer.concat(chunks).toString()));
    if (!parsed.success) return reply(400);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(parsed.data.phase === "preview" ? 4000 : 15000)]);
    const result = await routeTurn(parsed.data, signal, models);
    return reply(200, result);
  } catch (error) {
    if (!res.destroyed) return reply(error instanceof SyntaxError ? 400 : 503);
  }
}
