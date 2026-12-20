import { DynamoDBClient, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { checkPreviewAccess, type PreviewJwt } from "../api/preview-auth.js";
import { turn } from "./contract.js";
import { createModels } from "./models.js";
import { routeTurn, type Models } from "./router.js";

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
type Provider = keyof typeof limits;

class TrialEnded extends Error {}

// One counter per provider for the entire team, including failures and cancelled drafts.
// A deployment cannot extend an already started trial by changing its deadline.
export async function reserve(provider: Provider, end: number, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!(Date.now() < end)) throw new TrialEnded();
  try {
    // One numeric field per active UTC minute, bounded by the 24-hour trial.
    const minute = "m" + Math.floor(Date.now() / 60000);
    const { Attributes } = await store.send(new UpdateItemCommand({
      TableName: process.env.TRIAL_TABLE,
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

export async function handler(event: Event) {
  const reply = (statusCode: number, result: unknown = {}) => ({
    statusCode, headers: { "content-type": "application/json", "cache-control": "no-store" },
    body: JSON.stringify(result),
  });
  const denied = checkPreviewAccess(event.headers.origin, event.requestContext.authorizer?.jwt,
    process.env.WEB_ORIGIN, process.env.CLIENT_ID);
  if (denied) return reply(denied);
  if (event.routeKey !== "POST /conversation" || event.headers["content-type"] !== "application/json" ||
      event.isBase64Encoded || !event.body || Buffer.byteLength(event.body) > 16384) return reply(400);
  const end = Number(process.env.TRIAL_END_MS);
  if (!Number.isSafeInteger(end) || end <= Date.now() || end > Date.now() + 86_400_000) return reply(410);
  let body: unknown;
  try { body = JSON.parse(event.body); } catch { return reply(400); }
  const parsed = turn.safeParse(body);
  if (!parsed.success) return reply(400);
  const signal = AbortSignal.timeout(parsed.data.phase === "preview" ? 4000 : 15000);
  try {
    await reserve("decisions", end, signal);
    const models = await createModels(config, process.env.SECRET_ARN!, process.env.MODEL_ID!, signal);
    const metered: Models = {
      async decide(t, signal) {
        if (Date.now() >= end) throw new TrialEnded();
        signal.throwIfAborted();
        return models.decide(t, signal);
      },
      async analyze(t, signal) {
        await reserve("bedrock", end, signal);
        return models.analyze(t, signal);
      },
    };
    return reply(200, await routeTurn(parsed.data, signal, metered));
  } catch (error) {
    if (error instanceof TrialEnded) return reply(410);
    // Never log the event, model output or provider error message.
    const code = error instanceof Error ? error.name : "";
    console.warn(["AccessDeniedException", "ValidationException", "ThrottlingException", "TimeoutError",
      "ResourceNotFoundException", "ZodError"].includes(code) ? code : "Conversation failed");
    return reply(503);
  }
}
