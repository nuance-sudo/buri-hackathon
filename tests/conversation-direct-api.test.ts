import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DynamoDBClient, TransactWriteItemsCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { BedrockRuntimeClient } from "@aws-sdk/client-bedrock-runtime";
import { EVENT_START_MS, EVENT_END_MS } from "../src/api/event-access.js";
import { handler } from "../src/conversation/lambda.js";
import { selection } from "../src/conversation/contract.js";

const origin = "https://preview.example.org";
const base = selection.parse({ places: ["04"], date: "2026-06-13", hour: 8, from: 0, to: 23, metric: "hour",
  age: null, all: false, area: null, zoom: 0, view: "when" });
const input = { directSpans: true, phase: "submit", text: "夜7時の通過数", base, history: [] };
const request = {
  routeKey: "POST /conversation", headers: { origin, "content-type": "application/json" },
  requestContext: { authorizer: { jwt: {
    claims: { token_use: "access", client_id: "client", sub: "registered-user" },
    scopes: ["toyama-preview/read"],
  } } }, body: JSON.stringify(input),
};
const guest = { ...request, requestContext: {}, routeKey: "POST /event/conversation" };

type Question = { name: string; choices: { value: string; description: string }[] };
type Sent = { model: string; input: string; questions: Question[] };
const fetchDecision = vi.fn(async (_url: string, init: RequestInit) => {
  const { questions, input: payload } = JSON.parse(String(init.body)) as Sent;
  const data = JSON.parse(payload);
  expect(data).not.toHaveProperty("directSpans");
  expect(data).not.toHaveProperty("candidate");
  expect(data).not.toHaveProperty("sample");
  const span = Object.keys(data.candidates).find(id => data.candidates[id].text === "夜7時");
  const replies: Record<string, string | undefined> = {
    purpose: "read.value", span_time: span, op_time: "SET", meaning_time: "hour",
  };
  return Response.json({ answers: questions.map(({ name }) =>
    ({ name, type: "choice", choice: replies[name] ?? "none", confidence: .01 })) });
});

beforeEach(() => {
  vi.stubEnv("WEB_ORIGIN", origin).stubEnv("CLIENT_ID", "client")
    .stubEnv("PUBLIC_EVENT", "burikaigi2027").stubEnv("TRIAL_TABLE", "daily-table")
    .stubEnv("EVENT_TRIAL_TABLE", "event-table").stubEnv("SECRET_ARN", "fixture");
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 120000);
  vi.spyOn(DynamoDBClient.prototype, "send").mockImplementation(async () => ({}));
  vi.spyOn(SecretsManagerClient.prototype, "send").mockImplementation(async () => ({ SecretString: "fixture" }));
  vi.spyOn(BedrockRuntimeClient.prototype, "send").mockImplementation(async () => { throw Error("Unexpected model"); });
  vi.stubGlobal("fetch", fetchDecision);
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.clearAllMocks();
});

describe("public direct extraction", () => {
  it("accepts only the strict public submit shape within the existing access checks", async () => {
    expect((await handler({ ...request, requestContext: {} })).statusCode).toBe(401);
    expect((await handler({ ...request, headers: { ...request.headers, origin: "https://other.example" } })).statusCode).toBe(403);
    expect((await handler(guest)).statusCode).toBe(410);
    for (const patch of [
      { phase: "preview" }, { directSpans: false }, { extra: "no" }, { text: " " },
      { history: ["質問1", "質問2", "質問3", "質問4"] }, { pending: "a".repeat(601) },
      { base: { ...base, rows: [] } }, { text: "a".repeat(601) },
    ]) {
      expect((await handler({ ...request, body: JSON.stringify({ ...input, ...patch }) })).statusCode).toBe(400);
    }
    vi.stubEnv("PUBLIC_EVENT", "").stubEnv("TRIAL_END_MS", String(Date.now() + 60000));
    expect((await handler(request)).statusCode).toBe(400);
    expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
    expect(SecretsManagerClient.prototype.send).not.toHaveBeenCalled();
    expect(fetchDecision).not.toHaveBeenCalled();
  });

  it("charges one submission and two decision attempts and returns the checked selections", async () => {
    expect(await handler(request)).toMatchObject({ statusCode: 200, body: JSON.stringify({
      purpose: "read.value", picks: [{ field: "time", op: "SET", meaning: "hour", span: "T0_3" }],
    }) });
    const calls = vi.mocked(DynamoDBClient.prototype.send).mock.calls;
    expect(calls).toHaveLength(2);
    expect(calls[0][0]).toBeInstanceOf(TransactWriteItemsCommand);
    expect(calls[0][0]).toMatchObject({ input: { TransactItems: [
      { Update: { TableName: "daily-table", Key: { provider: { S: "2027-01-08#decisions" } } } },
      { Update: { TableName: "daily-table", Key: { provider: { S: expect.stringMatching(/^2027-01-08#user#/) } } } },
    ] } });
    expect(calls[1][0]).toBeInstanceOf(UpdateItemCommand);
    expect(calls[1][0]).toMatchObject({ input: { TableName: "daily-table", Key: { provider: { S: "2027-01-08#decisions" } } } });
    expect(fetchDecision).toHaveBeenCalledTimes(2);
    expect(fetchDecision.mock.calls.map(([, init]) => (JSON.parse(String(init.body)) as Sent).questions.length)).toEqual([9, 2]);
    expect(SecretsManagerClient.prototype.send).toHaveBeenCalledTimes(1);
    expect(BedrockRuntimeClient.prototype.send).not.toHaveBeenCalled();
  }, 30000);

  it("returns clarification on invalid output without retry or partial selections", async () => {
    fetchDecision.mockImplementationOnce(async (_url, init) => {
      const { questions } = JSON.parse(String(init.body)) as Sent;
      return Response.json({ answers: questions.map(({ name }) => ({
        name, type: "choice", choice: name === "purpose" ? "read.value" : name === "span_date" ? "T999_1000" : "none",
      })) });
    });
    expect(await handler(request)).toMatchObject({ statusCode: 200, body: '{"ask":true}' });
    expect(fetchDecision).toHaveBeenCalledOnce();
    expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
    expect(BedrockRuntimeClient.prototype.send).not.toHaveBeenCalled();
  });

  it("stops before the second provider call if the shared cap is reached", async () => {
    vi.mocked(DynamoDBClient.prototype.send).mockImplementationOnce(async () => ({}))
      .mockRejectedValueOnce(Object.assign(new Error(), { name: "ConditionalCheckFailedException" }));
    expect((await handler(request)).statusCode).toBe(410);
    expect(fetchDecision).toHaveBeenCalledOnce();
    expect(DynamoDBClient.prototype.send).toHaveBeenCalledTimes(2);
  });

  it("charges both event attempts to the shared event budget without a daily user charge", async () => {
    vi.mocked(Date.now).mockReturnValue(EVENT_START_MS);
    expect((await handler(guest)).statusCode).toBe(200);
    const calls = vi.mocked(DynamoDBClient.prototype.send).mock.calls;
    expect(calls).toHaveLength(2);
    for (const [command] of calls) {
      expect(command).toMatchObject({ input: { TableName: "event-table", Key: { provider: { S: "decisions" } },
        ExpressionAttributeValues: { ":end": { N: String(EVENT_END_MS) }, ":limit": { N: "1000" } } } });
    }
    expect(BedrockRuntimeClient.prototype.send).not.toHaveBeenCalled();
  });

  it("does not use the next day's allowance if the event ends during secret retrieval", async () => {
    vi.mocked(Date.now).mockReturnValue(EVENT_END_MS - 1000);
    vi.mocked(SecretsManagerClient.prototype.send).mockImplementationOnce(async () => {
      vi.mocked(Date.now).mockReturnValue(EVENT_END_MS);
      return { SecretString: "fixture" };
    });
    expect((await handler(guest)).statusCode).toBe(410);
    expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
    expect(fetchDecision).not.toHaveBeenCalled();
  });

  it("keeps an oversized candidate set out of the provider and counters", async () => {
    const body = JSON.stringify({ ...input, text: "富山駅の南口".repeat(48) });
    expect(await handler({ ...request, body })).toMatchObject({ statusCode: 200, body: '{"ask":true}' });
    expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
    expect(SecretsManagerClient.prototype.send).not.toHaveBeenCalled();
    expect(fetchDecision).not.toHaveBeenCalled();
  });

  it("reserves a failed provider request once and skips disconnected requests", async () => {
    fetchDecision.mockResolvedValueOnce(new Response("", { status: 503 }));
    expect((await handler(request)).statusCode).toBe(503);
    expect(fetchDecision).toHaveBeenCalledOnce();
    expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
    expect((await handler(request, AbortSignal.abort())).statusCode).toBe(503);
    expect(fetchDecision).toHaveBeenCalledOnce();
    expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
  });
});
