import { analysisKind } from "./analysis.js";
import type { Trial } from "./harness.mjs";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { z } from "zod";
import { decision, expectedTool, maxTurnBytes, purpose, purposeForTurn, reconcile, resolution, resolvePurpose, toolCall, turn } from "./contract.js";
import type { response, Turn } from "./contract.js";
import { fixedConditionAnswers, inspectConditions, InvalidConditionAnswer, parseConditionAnswers, verifiedPatch } from "./condition-decision.js";
import { intent, interpret } from "./interpret.js";
import { decisionAnswers, parseReview, reviewFields, type Field, type Trace } from "./review.js";
export type { Trace } from "./review.js";

export interface Models {
  decide(input: Turn, signal: AbortSignal): Promise<unknown>;
  resolve?(input: Turn, signal: AbortSignal): Promise<unknown>;
  review?(input: Turn, signal: AbortSignal, fields: readonly string[]): Promise<unknown>;
  analyze(input: Turn, signal: AbortSignal): Promise<unknown>;
}

export interface RouteOptions {
  analysis?: "fixed" | Trial;
  reserveAgentRun?: () => Promise<void>;
  threshold?: number;
  review?: boolean;
  trace?: (trace: Trace) => void;
  // Local evaluation observer for the delegated turn, independent of model call counts.
  onAnalysis?: (input: Turn) => void;
}

// A reservation failure is not a provider attempt. Timeouts and bad replies are.
export class CallLimit extends Error {}
export class AgentLimit extends Error {}
type Reply = z.infer<typeof response>;

function reviewSettings(options: RouteOptions) {
  const configured = process.env.CONVERSATION_REVIEW_THRESHOLD?.trim();
  const threshold = options.threshold ?? (configured ? Number(configured) : 0.8);
  if (!Number.isFinite(threshold) || threshold < 0 || threshold > 1) throw new Error("Invalid threshold");
  return { threshold, enabled: options.review ?? Boolean(configured) };
}

async function chooseConditions(t: Turn, signal: AbortSignal, models: Models | undefined,
  options: RouteOptions, trace: Trace): Promise<Reply> {
  const provider = models ? "decisions" : "fixed";
  const { threshold, enabled } = reviewSettings(options);
  function ask(key?: string): Reply {
    const field = key?.endsWith("_time") ? "time" : key?.endsWith("_metric") ? "aggregation" : "purpose";
    return { version: 2, provider, choice: "clarify", need: "clarify", clarifyField: field,
      purpose: t.need === "clarify" ? t.purpose ?? purposeForTurn(t) : "clarify" };
  }
  if ((t.need === "clarify" && !t.options) || t.conditions!.some(s => s.op === "UNKNOWN")) {
    trace.reason = "missingSlot";
    return ask();
  }
  if (models) trace.calls.decide++;
  const first = parseConditionAnswers(t, models ? await models.decide(t, signal) : fixedConditionAnswers(t, 1));
  signal.throwIfAborted();
  // Log only a closed purpose label, never a user-supplied candidate ID or evidence.
  trace.first = { purpose: { choice: purpose.parse(first.purpose.choice), confidence: first.purpose.confidence } };
  let check = inspectConditions(t, first, models ? threshold : 0);
  trace.reason = models ? check.reason : "fixed";
  if (check.incomplete) {
    trace.reason = "missingSlot";
    return ask("op_time");
  }
  if (check.requested.length) {
    if (!enabled || !models?.review) return ask(check.requested[0]);
    trace.reason = "reviewFailed";
    trace.calls.review++;
    const raw = await models.review(t, signal, check.requested);
    signal.throwIfAborted();
    trace.reason = "invalidReview";
    const patch = verifiedPatch(t, check.requested, raw);
    trace.reason = check.reason;
    check = inspectConditions(t, first, threshold, patch);
  }
  if (check.requested.length || !check.applied || check.completion === "unavailable") {
    trace.reason = "unresolved";
    return ask(check.requested[0]);
  }
  const conditions = check.changes;
  if (check.completion) {
    return { version: 2, provider, choice: "clarify", purpose: check.selected, need: "clarify",
      completion: check.completion, conditions };
  }
  const selected = resolvePurpose(t, check.selected);
  if (selected.need === "clarify") return ask();
  if (selected.need === "direct" && check.selected === "read.value")
    trace.finalOperation = check.applied.metric === "hour" ? "lookup" : check.applied.metric;
  const choice = selected.need === "direct" && selected.purpose === "read.series" ? "chart" : fixedChoice(selected);
  return { version: 2, provider, choice, purpose: check.selected, need: selected.need, conditions };
}

async function chooseV2(t: Turn, signal: AbortSignal, models: Models | undefined, options: RouteOptions, trace: Trace) {
  const provider = models ? "decisions" : "fixed";
  function ask(field: Field): Reply {
    const purpose = t.need === "clarify" ? t.purpose ?? purposeForTurn(t) : "clarify";
    return { version: 2, provider, choice: "clarify", purpose, need: "clarify",
      clarifyField: field, ...(field === "time" && { clarifyTime: true }) };
  }
  if (!models) {
    const selected = resolvePurpose(t, t.purpose ?? purposeForTurn(t));
    trace.reason = "fixed";
    return { version: 2, provider, choice: fixedChoice(selected), purpose: selected.purpose, need: selected.need } satisfies Reply;
  }

  // A missing threshold disables review. Only clients offering validated
  // fallback options can ask Bedrock to resolve the outstanding question.
  const { threshold, enabled } = reviewSettings(options);
  trace.calls.decide++;
  const first = decisionAnswers.parse(await models.decide(t, signal));
  trace.first = first;
  signal.throwIfAborted();
  const { selected, requested, reason, conflicts, missing, time, canAggregate } = reviewFields(t, first, threshold);
  trace.reason = t.phase === "preview" ? "preview" : missing ? "missingSlot" : reason;
  if (missing) return ask(time.kind === "ask" || t.need === "hours" ? "time" : "purpose");
  if (t.phase === "submit" && requested.length) {
    if (!enabled || !models.review) return ask(requested[0]);
    trace.reason = "reviewFailed";
    trace.calls.review++;
    const patch = await models.review(t, signal, requested);
    signal.throwIfAborted();
    trace.reason = "invalidReview";
    Object.assign(selected, parseReview(patch, requested));
    const unresolved = requested.find(k => conflicts(k, selected));
    if (unresolved) {
      trace.reason = "unresolved";
      return ask(unresolved);
    }
    trace.reason = reason;
  }
  const plan = resolvePurpose(t, selected.purpose);
  if (plan.need === "clarify") return ask("purpose");
  const choice = plan.need === "direct" && selected.purpose === "read.series" ? "chart" : fixedChoice(plan);
  const metric = canAggregate && time.kind === "range" && plan.need === "direct" &&
    (selected.aggregation === "sum" || selected.aggregation === "mean")
    ? selected.aggregation : undefined;
  return { version: 2, provider, choice, purpose: selected.purpose, need: plan.need, ...(metric && { metric }) } satisfies Reply;
}

function fixedChoice(t: Turn) {
  if (t.need === "clarify") return "clarify";
  return t.need === "direct" ? decision.parse(t.candidate.view) : "analysis";
}

export async function routeTurn(t: Turn, signal: AbortSignal, models?: Models, options: RouteOptions = {}): Promise<Reply> {
  const trace: Trace = { phase: t.phase, reason: "invalidResponse", calls: { decide: 0, review: 0, analyze: 0 } };
  try {
    signal.throwIfAborted();
    // Never forward synthetic measurements to Decisions or the legacy model.
    const { sample, ...request } = t;
    t = request;
    if (sample && (!options.analysis || !analysisKind(t))) throw Error("Unexpected analysis input");
    let reply: Reply;
    if (t.version === 2) {
      const resolve = t.conditions ? undefined : models?.resolve;
      const direct = t.phase === "submit" && t.need === "clarify" && t.options && resolve;
      const picked = t.conditions ? await chooseConditions(t, signal, models, options, trace)
        : direct ? undefined : await chooseV2(t, signal, models, options, trace);
      if (t.phase === "submit" && t.options && resolve &&
          (!picked || (picked.choice === "clarify" && trace.reason !== "missingSlot"))) {
        signal.throwIfAborted();
        trace.reason = "invalidResolution";
        trace.calls.review++;
        const action = resolution.parse(await resolve(t, signal));
        signal.throwIfAborted();
        if (!t.options.includes(action)) throw new Error("Unexpected resolution");
        trace.reason = "resolve";
        trace.finalView = action === "candidate" ? t.candidate.view : "analysis";
        trace.finalOperation = action;
        return { version: 2, provider: "bedrock", choice: "analysis", action };
      }
      if (!picked) throw new Error("Missing decision");
      reply = picked;
      trace.finalPurpose = reply.purpose;
      if (reply.completion) {
        trace.finalOperation = reply.completion;
        return reply;
      }
      t = resolvePurpose(t, reply.purpose!);
    } else if (models) {
      trace.calls.decide++;
      const picked = interpret(t, intent.parse(await models.decide(t, signal)));
      trace.reason = "legacy";
      reply = { provider: "decisions", ...picked };
    } else {
      trace.reason = "fixed";
      reply = { provider: "fixed", choice: fixedChoice(t) };
    }
    signal.throwIfAborted();
    const route = reconcile(t, reply.choice);
    trace.finalView = route;
    if (t.phase === "preview") return reply;
    if (route !== "analysis") {
      trace.finalOperation ??= route === "clarify" ? "clarify" : reply.purpose === "read.value"
        ? reply.metric ?? (t.candidate.metric === "hour" ? "lookup" : t.candidate.metric)
        : reply.purpose ?? route;
      return reply;
    }
    const expected = expectedTool(t);
    if (sample && options.analysis && analysisKind(t)) {
      const { runAnalysis } = await import("./harness.mjs");
      const reason = trace.reason;
      trace.reason = "invalidTool";
      options.onAnalysis?.(t);
      const analysis = await runAnalysis(t, sample, signal, () => trace.calls.analyze++,
        options.analysis === "fixed" ? undefined : options.analysis, options.reserveAgentRun);
      trace.reason = reason;
      trace.finalOperation = "analysis." + analysis.focus;
      return { ...reply, agent: options.analysis === "fixed" ? "fixed" : "bedrock", tool: expected, analysis };
    }
    let tool = expected;
    if (models) {
      const reason = trace.reason;
      trace.reason = "invalidTool";
      trace.calls.analyze++;
      tool = toolCall.parse(await models.analyze(t, signal));
      signal.throwIfAborted();
      if (tool.name !== expected.name || tool.operation !== expected.operation) throw new Error("Unexpected operation");
      trace.reason = reason;
    }
    trace.finalOperation = tool.name + "." + tool.operation;
    return { ...reply, agent: models ? "bedrock" : "fixed", tool };
  } catch (error) {
    // Invalid selections ask for confirmation. Provider failures, cancellation
    // and exhausted quotas retain their own error and never trigger a retry.
    if (t.conditions && error instanceof InvalidConditionAnswer) {
      trace.finalView = trace.finalOperation = "clarify";
      return { version: 2, provider: "decisions", choice: "clarify", purpose: "clarify", need: "clarify" };
    }
    if (error instanceof AgentLimit) trace.reason = "noBudget";
    if (error instanceof CallLimit) {
      const stage = trace.calls.analyze ? "analyze" : trace.calls.review ? "review" : "decide";
      if (trace.calls[stage]) trace.calls[stage]--;
      trace.reason = "noBudget";
    }
    throw error;
  } finally {
    options.trace?.(trace);
  }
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
      if (size > maxTurnBytes) return reply(413);
      chunks.push(chunk);
    }
    const parsed = turn.safeParse(JSON.parse(Buffer.concat(chunks).toString()));
    if (!parsed.success) return reply(400);
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(parsed.data.phase === "preview" ? 4000 : 15000)]);
    const result = await routeTurn(parsed.data, signal, models, { analysis: models ? undefined : "fixed" });
    return reply(200, result);
  } catch (error) {
    if (!res.destroyed) return reply(error instanceof SyntaxError ? 400 : 503);
  }
}
