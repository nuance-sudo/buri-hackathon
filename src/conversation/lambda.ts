import { generateAnalysis, assistResponsesModel } from "./assist-responses.js";
import { chooseLayout, layoutRequest, mayGenerate } from "./assist-b.js";
import { assistRequest, suggest } from "./assist.js";
import { chooseEventInquiry, eventInquiryRequest } from "./event-inquiry.js";
import { createHash } from "node:crypto";
import { DynamoDBClient, TransactWriteItemsCommand, UpdateItemCommand, type Update } from "@aws-sdk/client-dynamodb";
import { checkPreviewAccess, type PreviewJwt } from "../api/preview-auth.js";
import { EVENT_END_MS, isEventOpen } from "../api/event-access.js";
import { redact } from "./test-log.js";
import { saveTestLog } from "./test-log-store.js";
import { agentRuns } from "./analysis.js";
import { maxTurnBytes, turn } from "./contract.js";
import { b3Request, chooseB3 } from "./b3.js";
import { dispatch, dispatchRequest } from "./dispatch.js";
import { readDecisionKey, interpretHistory, createModels, createDirectDecider, purposeQuestion } from "./models.js";
import { directRequest, directReply } from "./direct-request.js";
import { routeTurn, AgentLimit, CallLimit, type Models } from "./router.js";

interface Event {
  routeKey: string;
  headers: Record<string, string>;
  requestContext: { authorizer?: { jwt?: PreviewJwt } };
  body?: string;
  isBase64Encoded?: boolean;
}

const config = { region: "ap-northeast-1", maxAttempts: 1, ignoreConfiguredEndpointUrls: true };
const store = new DynamoDBClient(config);
const limits = { decisions: 1000, bedrock: 200 } as const;
const dailyResponsesLimit = 100;
type Provider = keyof typeof limits;

class TrialEnded extends CallLimit {}
class DailyLimit extends Error {}

const dayMs = 86_400_000;
const jstOffset = 9 * 60 * 60 * 1000;

function dailyWindow(now: number) {
  const nextMidnightJst = (Math.floor((now + jstOffset) / dayMs) + 1) * dayMs;
  return {
    day: new Date(nextMidnightJst - 1).toISOString().slice(0, 10),
    end: nextMidnightJst - jstOffset,
  };
}

function dailyUpdate(table: string, key: string, limit: number, end: number): Update {
  return {
    TableName: table,
    Key: { provider: { S: key } },
    ConditionExpression: "attribute_not_exists(provider) OR attempts < :limit",
    UpdateExpression: "SET expiresAt = :expiry ADD attempts :one",
    ExpressionAttributeValues: {
      ":expiry": { N: String(Math.floor(end / 1000) + 2 * 86400) },
      ":limit": { N: String(limit) },
      ":one": { N: "1" },
    },
  };
}

function exemptDailyUpdate(table: string, key: string, end: number): Update {
  // Same increment and TTL as dailyUpdate, without the per-user cap.
  const { ConditionExpression: _condition, ...update } = dailyUpdate(table, key, 0, end);
  const { ":limit": _limit, ...values } = update.ExpressionAttributeValues!;
  return { ...update, ExpressionAttributeValues: values };
}

function cancelCode(error: unknown, index: number) {
  if (!(error instanceof Error) || error.name !== "TransactionCanceledException") return undefined;
  return (error as Error & { CancellationReasons?: { Code?: string }[] }).CancellationReasons?.[index]?.Code;
}

function checkDeadline(end: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (Date.now() >= end) throw new TrialEnded();
}

async function reserveDailySubmit(table: string, day: string, subject: string, end: number, signal: AbortSignal,
  provider: Provider = "decisions") {
  const userKey = createHash("sha256").update(subject).digest("hex");
  checkDeadline(end, signal);
  const globalKey = day + "#" + provider;
  const userItem = day + "#user#" + userKey;
  try {
    // The user and global provider counters advance together.
    await store.send(new TransactWriteItemsCommand({ TransactItems: [
      { Update: dailyUpdate(table, globalKey, limits[provider], end) },
      { Update: dailyUpdate(table, userItem, 30, end) },
    ] }), { abortSignal: signal });
  } catch (error) {
    if (cancelCode(error, 0) === "ConditionalCheckFailed") throw new TrialEnded();
    if (cancelCode(error, 1) !== "ConditionalCheckFailed") throw error;
    // Personal cap reached: retry once only for accounts an administrator exempted.
    checkDeadline(end, signal);
    try {
      await store.send(new TransactWriteItemsCommand({ TransactItems: [
        { Update: dailyUpdate(table, globalKey, limits[provider], end) },
        { Update: exemptDailyUpdate(table, userItem, end) },
        { ConditionCheck: {
          TableName: table,
          Key: { provider: { S: "quota-exempt#" + userKey } },
          ConditionExpression: "#enabled = :enabled",
          ExpressionAttributeNames: { "#enabled": "enabled" },
          ExpressionAttributeValues: { ":enabled": { BOOL: true } },
        } },
      ] }), { abortSignal: signal });
    } catch (retry) {
      if (cancelCode(retry, 0) === "ConditionalCheckFailed") throw new TrialEnded();
      if (cancelCode(retry, 2) === "ConditionalCheckFailed") throw new DailyLimit();
      throw retry;
    }
  }
  checkDeadline(end, signal);
}

async function reserveCounter(update: Update, end: number, signal: AbortSignal, exhausted: Error) {
  checkDeadline(end, signal);
  try {
    await store.send(new UpdateItemCommand(update), { abortSignal: signal });
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") throw exhausted;
    throw error;
  }
  checkDeadline(end, signal);
}

// One counter per provider for the entire team, including failures and cancelled drafts.
// A deployment cannot extend an already started trial by changing its deadline.
export async function reserve(provider: Provider, end: number, signal: AbortSignal, table = process.env.TRIAL_TABLE) {
  signal.throwIfAborted();
  if (!(Date.now() < end)) throw new TrialEnded();
  try {
    // One numeric field per active UTC minute, bounded by the 24-hour trial.
    const minute = "m" + Math.floor(Date.now() / 60000);
    const { Attributes } = await store.send(new UpdateItemCommand({
      TableName: table,
      Key: { provider: { S: provider } },
      ConditionExpression: "attribute_not_exists(provider) OR (deadline = :end AND attempts < :limit)",
      UpdateExpression: "SET deadline = :end ADD attempts :one, #minute :one",
      ExpressionAttributeNames: { "#minute": minute },
      ReturnValues: "UPDATED_NEW",
      ExpressionAttributeValues: {
        ":end": { N: String(end) }, ":one": { N: "1" }, ":limit": { N: String(limits[provider]) },
      },
    }), { abortSignal: signal });
    const count = Number(Attributes?.[minute]?.N);
    if (count === (provider === "decisions" ? 60 : 15)) {
      console.warn("High conversation traffic", { provider, count });
    }
  } catch (error) {
    if (error instanceof Error && error.name === "ConditionalCheckFailedException") throw new TrialEnded();
    throw error;
  }
  signal.throwIfAborted();
  if (!(Date.now() < end)) throw new TrialEnded();
}

export async function handler(event: Event, disconnect?: AbortSignal) {
  const reply = (statusCode: number, result: unknown = {}) => ({
    statusCode, headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(result),
  });
  const now = Date.now();
  const eventBudget = isEventOpen(now);
  const eventRoute = event.routeKey === "POST /event/conversation";
  if (eventRoute) {
    if (!process.env.WEB_ORIGIN || event.headers.origin !== process.env.WEB_ORIGIN) return reply(403);
    if (!eventBudget || !process.env.EVENT_TRIAL_TABLE) return reply(410);
  } else {
    const denied = checkPreviewAccess(event.headers.origin, event.requestContext.authorizer?.jwt,
      process.env.WEB_ORIGIN, process.env.CLIENT_ID);
    if (denied) return reply(denied);
  }
  const testLog = event.routeKey === "POST /test-log";
  if ((!eventRoute && !testLog && event.routeKey !== "POST /conversation") || event.headers["content-type"] !== "application/json" ||
      event.isBase64Encoded || !event.body || Buffer.byteLength(event.body) > maxTurnBytes) return reply(400);
  // On the event day, authenticated requests share the same budget as guest requests.
  const publicDaily = process.env.PUBLIC_EVENT === "burikaigi2027" && !eventBudget;
  const window = dailyWindow(now);
  const end = eventBudget ? EVENT_END_MS : publicDaily ? window.end : Number(process.env.TRIAL_END_MS);
  const table = eventBudget ? process.env.EVENT_TRIAL_TABLE : process.env.TRIAL_TABLE;
  if (!Number.isSafeInteger(end) || end <= Date.now() || end > Date.now() + dayMs) return reply(410);
  if ((eventBudget || publicDaily) && !table) return reply(503);
  let body: unknown;
  try { body = JSON.parse(event.body); } catch { return reply(400); }
  if (testLog) {
    const sub = event.requestContext.authorizer?.jwt?.claims?.sub;
    if (!publicDaily || !table || typeof sub !== "string" || !sub || sub.length > 128) return reply(403);
    const signal = AbortSignal.timeout(5000);
    const result = await saveTestLog(store, table, sub, body,
      disconnect instanceof AbortSignal ? AbortSignal.any([signal, disconnect]) : signal);
    return reply(result.statusCode, result.statusCode === 200 ? { id: result.id, startedAt: result.startedAt } : {});
  }
  const assist = assistRequest.safeParse(body);
  const layout = layoutRequest.safeParse(body);
  const inquiry = eventInquiryRequest.safeParse(body);
  if ((assist.success || layout.success || inquiry.success) && !publicDaily) return reply(403);
  if (layout.success && layout.data.responses && redact(layout.data.text) !== layout.data.text) return reply(400);
  const b3 = b3Request.safeParse(body);
  if (b3.success && !publicDaily) return reply(403);
  const routing = dispatchRequest.safeParse(body);
  const direct = directRequest.safeParse(body);
  const parsed = turn.safeParse(body);
  const usesDecider = direct.success || routing.success || b3.success || assist.success || layout.success || inquiry.success;
  if (!parsed.success && !usesDecider) return reply(400);
  if ((routing.success || direct.success) && process.env.PUBLIC_EVENT !== "burikaigi2027") return reply(400);
  const sub = event.requestContext.authorizer?.jwt?.claims?.sub;
  const subject = typeof sub === "string" && sub.length <= 128 ? sub : undefined;
  const fixed = !process.env.PUBLIC_EVENT && process.env.STRANDS_ANALYSIS === "fixed";
  if (parsed.success && parsed.data.sample && !fixed) return reply(400);
  if ((publicDaily || (fixed && parsed.success && parsed.data.sample)) && !subject) return reply(401);
  if (publicDaily && parsed.success && parsed.data.phase !== "submit") return reply(403);
  const deadline = AbortSignal.timeout(parsed.success && parsed.data.phase === "preview" ? 4000 : 15000);
  const signal = disconnect instanceof AbortSignal ? AbortSignal.any([deadline, disconnect]) : deadline;

  // Only the server selects the pool. A run covers the entire Harness loop.
  async function reserveAgentRun() {
    if (!table) throw Error("Missing counter table");
    const until = Math.min(end, window.end);
    let key = "agent";
    if (!eventBudget) {
      if (!subject) throw Error("Missing subject");
      key = window.day + "#agent#" + createHash("sha256").update(subject).digest("hex");
    }
    const limit = eventBudget ? agentRuns.eventTotal : agentRuns.dailyPerUser;
    await reserveCounter(dailyUpdate(table, key, limit, until), until, signal, new AgentLimit());
  }
  try {
    if (usesDecider) {
      // Share one Secrets Manager read for this submission only.
      let key: Promise<string> | undefined;
      const loadKey = () => key ??= readDecisionKey(config, process.env.SECRET_ARN!, signal);
      let submitted = false;
      const decide = createDirectDecider(config, process.env.SECRET_ARN!, signal, async () => {
        if (publicDaily && subject) {
          if (!submitted) await reserveDailySubmit(table!, window.day, subject, end, signal);
          else await reserveCounter(dailyUpdate(table!, window.day + "#decisions", limits.decisions, end),
            end, signal, new TrialEnded());
        } else {
          await reserve("decisions", end, signal, table);
        }
        submitted = true;
      }, () => checkDeadline(end, signal), loadKey);
      if (inquiry.success) return reply(200, await chooseEventInquiry(inquiry.data, decide));
      if (layout.success) {
        const choice = await chooseLayout(layout.data, decide);
        if (!publicDaily || process.env.ASSIST_RESPONSES_ENABLED !== "true" ||
            process.env.ASSIST_RESPONSES_MODEL !== assistResponsesModel ||
            !mayGenerate(layout.data, choice)) return reply(200, choice);

        // The member and Decisions counters were reserved together above.
        // Only an eligible analysis may spend an additional provider call.
        try {
          const stop = AbortSignal.any([signal, AbortSignal.timeout(8000)]);
          await reserveCounter(dailyUpdate(table!, window.day + "#responses", dailyResponsesLimit, end),
            end, stop, new TrialEnded());
          const {text,current,multiple,context} = layout.data;
          const token = await loadKey();
          checkDeadline(end, stop);
          const plan = await generateAnalysis({text,current,multiple,context}, token, stop);
          return reply(200, {...choice,generation:{plan}});
        } catch (error) {
          signal.throwIfAborted();
          return reply(200, {...choice,generation:{error:error instanceof TrialEnded ? "limit" : "unavailable"}});
        }
      }
      if (assist.success) return reply(200, await suggest(assist.data, decide));
      if (b3.success) return reply(200, await chooseB3(b3.data, decide));
      if (routing.success) return reply(200, await dispatch(routing.data, decide, async input => {
        if (publicDaily) await reserveCounter(dailyUpdate(table!, window.day + "#bedrock", limits.bedrock, end),
          end, signal, new TrialEnded());
        else await reserve("bedrock", end, signal, table);
        return interpretHistory(config, process.env.MODEL_ID!, input, signal);
      }));
      if (!direct.success) return reply(400);
      return reply(200, await directReply(direct.data, signal, purposeQuestion(), decide));
    }
    if (!parsed.success) return reply(400);
    // Analysis-only requests reserve the user and Bedrock counters together
    // at invocation, after the server validates the proposed operation.
    const analysisOnly = parsed.data.analysisOnly;
    if (!analysisOnly) {
      if (publicDaily && subject) await reserveDailySubmit(table!, window.day, subject, end, signal);
      else await reserve("decisions", end, signal, table);
    }
    if (fixed) return reply(200, await routeTurn(parsed.data, signal, undefined, { analysis: "fixed", reserveAgentRun }));
    const models = await createModels(config, process.env.SECRET_ARN!, process.env.MODEL_ID!, signal);
    async function reserveBedrock(signal: AbortSignal) {
      if (analysisOnly && publicDaily && subject)
        await reserveDailySubmit(table!, window.day, subject, end, signal, "bedrock");
      else if (publicDaily) await reserveCounter(dailyUpdate(table!, window.day + "#bedrock", limits.bedrock, end),
        end, signal, new TrialEnded());
      else await reserve("bedrock", end, signal, table);
    }
    const metered: Models = {
      async decide(t, signal) {
        if (Date.now() >= end) throw new TrialEnded();
        signal.throwIfAborted();
        return models.decide(t, signal);
      },
      resolve: models.resolve && (async (t, signal) => {
        await reserveBedrock(signal);
        return models.resolve!(t, signal);
      }),
      review: models.review && (async (t, signal, fields) => {
        await reserveBedrock(signal);
        return models.review!(t, signal, fields);
      }),
      async analyze(t, signal) {
        await reserveBedrock(signal);
        return models.analyze(t, signal);
      },
    };
    return reply(200, await routeTurn(parsed.data, signal, metered, {
      reserveAgentRun,
      // Trace contains only validated choices, confidence, routing and call counts.
      trace: parsed.data.version === 2 ? trace => console.info("Conversation route", trace) : undefined,
    }));
  } catch (error) {
    if (error instanceof AgentLimit) return reply(429, { code: eventBudget ? "AGENT_EVENT_LIMIT" : "AGENT_DAILY_LIMIT" });
    if (error instanceof DailyLimit) return reply(429, { code: "DAILY_USER_LIMIT" });
    if (error instanceof TrialEnded) return reply(410);
    // Never log the event, model output or provider error message.
    const code = error instanceof Error ? error.name : "";
    console.warn(["AccessDeniedException", "ValidationException", "ThrottlingException", "TimeoutError",
      "ResourceNotFoundException", "ZodError"].includes(code) ? code : "Conversation failed");
    return reply(503);
  }
}
