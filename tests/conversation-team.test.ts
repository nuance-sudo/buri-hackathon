import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import { DynamoDBClient, TransactWriteItemsCommand, UpdateItemCommand } from "@aws-sdk/client-dynamodb";
import { EVENT_START_MS, EVENT_END_MS } from "../src/api/event-access.js";
import * as router from "../src/conversation/router.js";
import { parseLayoutReply } from "../src/conversation/assist-b.js";
import { turn } from "../src/conversation/contract.js";
import { handler, reserve } from "../src/conversation/lambda.js";
import { createModels, createDirectDecider } from "../src/conversation/models.js";

vi.mock("../src/conversation/models.js", () => ({ createModels: vi.fn(), createDirectDecider: vi.fn() }));
const decide = vi.fn(async () => ({ view: "analysis", time: "inherit", aggregation: "unspecified" }));
const analyze = vi.fn(async () => ({ name: "comparePlaces", operation: "share" }));
const origin = "https://preview.example.org";
const base = { places: ["17"], date: "2026-06-13", hour: 13, from: 0, to: 23, metric: "hour",
  age: null, all: false, area: null, zoom: 0, view: "event" };
const input = { text: "試食を5％分用意するなら？", history: [], need: "share", ratio: 5, base, candidate: base };
const event = {
  routeKey: "POST /conversation", headers: { origin, "content-type": "application/json" },
  requestContext: { authorizer: { jwt: { claims: { token_use: "access", client_id: "client" },
    scopes: ["toyama-preview/read"] } } },
  body: JSON.stringify({ ...input, phase: "submit" }),
};
beforeEach(() => {
  vi.stubEnv("CLIENT_ID", "client").stubEnv("WEB_ORIGIN", origin).stubEnv("TRIAL_END_MS", String(Date.now() + 60000));
  vi.mocked(createModels).mockResolvedValue({ decide, analyze });
  vi.spyOn(DynamoDBClient.prototype, "send").mockImplementation(async () => ({}));
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.clearAllMocks(); });

it("rejects unauthenticated, cross-origin, answer-bearing and expired turns before reservation", async () => {
  expect((await handler({ ...event, requestContext: {} })).statusCode).toBe(401);
  expect((await handler({ ...event, headers: { ...event.headers, origin: "null" } })).statusCode).toBe(403);
  for (const field of [{ previous: "回答" }, { candidate: { ...base, passingCount: 10 } }]) {
    expect((await handler({ ...event, body: JSON.stringify({ ...input, ...field, phase: "preview" }) })).statusCode).toBe(400);
  }
  vi.stubEnv("TRIAL_END_MS", String(Date.now()));
  expect((await handler(event)).statusCode).toBe(410);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  expect(createModels).not.toHaveBeenCalled();
});
it("reserves each paid call once and keeps analysis out of drafts", async () => {
  const draft = await handler({ ...event, body: JSON.stringify({ ...input, phase: "preview" }) });
  expect(draft.statusCode).toBe(200);
  expect(analyze).not.toHaveBeenCalled();
  const submit = await handler(event);
  expect(submit.statusCode).toBe(200);
  expect(analyze).toHaveBeenCalledTimes(1);
  const reserve = vi.mocked(DynamoDBClient.prototype.send);
  expect(reserve).toHaveBeenCalledTimes(3);
  for (const [index, provider, limit] of [[1, "decisions", "1000"], [2, "decisions", "1000"], [3, "bedrock", "200"]] as const) {
    expect(reserve).toHaveBeenNthCalledWith(index, expect.objectContaining({ input: expect.objectContaining({
      Key: { provider: { S: provider } }, ExpressionAttributeValues: expect.objectContaining({ ":limit": { N: limit } }),
    }) }), expect.anything());
  }
});
it("fails closed when a shared counter is exhausted", async () => {
  vi.mocked(DynamoDBClient.prototype.send).mockRejectedValueOnce(Object.assign(new Error(), { name: "ConditionalCheckFailedException" }));
  expect((await handler(event)).statusCode).toBe(410);
  expect(createModels).not.toHaveBeenCalled();
});
it("logs only the provider and count when a busy minute reaches the threshold", async () => {
  const now = Date.now();
  vi.spyOn(Date, "now").mockReturnValue(now);
  const warning = vi.spyOn(console, "warn").mockImplementation(() => {});
  const minute = "m" + Math.floor(now / 60000);
  for (const [provider, threshold] of [["decisions", 60], ["bedrock", 15]] as const) {
    warning.mockClear();
    for (const count of [threshold - 1, threshold, threshold + 1]) {
      vi.mocked(DynamoDBClient.prototype.send).mockImplementationOnce(async () => ({
        Attributes: { [minute]: { N: String(count) } },
      }));
      await reserve(provider, now + 60000, new AbortController().signal);
    }
    expect(warning.mock.calls).toEqual([["High conversation traffic", { provider, count: threshold }]]);
    expect(DynamoDBClient.prototype.send).toHaveBeenLastCalledWith(expect.objectContaining({ input: expect.objectContaining({
      ExpressionAttributeNames: { "#minute": minute }, ReturnValues: "UPDATED_NEW",
    }) }), expect.anything());
  }
});

const guest = { ...event, routeKey: "POST /event/conversation", requestContext: {} };
const member = { ...event, requestContext: { authorizer: { jwt: {
  claims: { ...event.requestContext.authorizer.jwt.claims, sub: "registered-user" },
  scopes: event.requestContext.authorizer.jwt.scopes,
} } } };
function enablePublic() {
  vi.stubEnv("PUBLIC_EVENT", "burikaigi2027")
    .stubEnv("TRIAL_TABLE", "daily-table").stubEnv("EVENT_TRIAL_TABLE", "event-table")
    .stubEnv("TRIAL_END_MS", "");
}
it("uses the event budget only during the approved JST day, including authenticated requests", async () => {
  const clock = vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS);
  expect((await handler(guest)).statusCode).toBe(410);
  enablePublic();
  clock.mockReturnValue(EVENT_START_MS - 1);
  expect((await handler(guest)).statusCode).toBe(410);
  clock.mockReturnValue(EVENT_START_MS);
  expect((await handler({ ...guest, headers: { ...guest.headers, origin: "https://evil.example" } })).statusCode).toBe(403);
  expect((await handler({ ...guest, body: "bad" })).statusCode).toBe(400);
  expect((await handler({ ...event, requestContext: {} })).statusCode).toBe(401);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  expect((await handler(guest)).statusCode).toBe(200);
  expect((await handler(member)).statusCode).toBe(200);
  const calls = vi.mocked(DynamoDBClient.prototype.send).mock.calls;
  expect(calls).toHaveLength(4);
  expect(calls.every(([command]) => (command as { input: { TableName: string } }).input.TableName === "event-table")).toBe(true);
  expect(calls[0][0]).toMatchObject({ input: { ExpressionAttributeValues: {
    ":end": { N: String(EVENT_END_MS) }, ":limit": { N: "1000" },
  } } });
  clock.mockReturnValue(EVENT_END_MS);
  expect((await handler(guest)).statusCode).toBe(410);
  expect(DynamoDBClient.prototype.send).toHaveBeenCalledTimes(4);
});
it("meters authenticated submissions by user and global budget, resetting keys at midnight JST", async () => {
  enablePublic();
  const clock = vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 1);
  expect((await handler({ ...event, requestContext: {} })).statusCode).toBe(401);
  expect((await handler(event)).statusCode).toBe(401);
  expect((await handler({ ...member, body: JSON.stringify({ ...input, phase: "preview" }) })).statusCode).toBe(403);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  expect((await handler(member)).statusCode).toBe(200);
  clock.mockReturnValue(EVENT_END_MS);
  expect((await handler(member)).statusCode).toBe(200);
  const calls = vi.mocked(DynamoDBClient.prototype.send).mock.calls;
  expect(calls).toHaveLength(4);
  for (const [i, day] of [[0, "2027-01-08"], [2, "2027-01-10"]] as const) {
    expect(calls[i][0]).toMatchObject({ input: { TransactItems: [
      { Update: { TableName: "daily-table", Key: { provider: { S: day + "#decisions" } },
        ConditionExpression: "attribute_not_exists(provider) OR attempts < :limit",
        ExpressionAttributeValues: { ":limit": { N: "1000" }, ":expiry": { N: expect.stringMatching(/^\d+$/) } } } },
      { Update: { TableName: "daily-table", Key: { provider: { S: expect.stringMatching(new RegExp("^" + day + "#user#[a-f0-9]{64}$")) } },
        ConditionExpression: "attribute_not_exists(provider) OR attempts < :limit",
        ExpressionAttributeValues: { ":limit": { N: "30" }, ":expiry": { N: expect.stringMatching(/^\d+$/) } } } },
    ] } });
    expect(calls[i + 1][0]).toMatchObject({ input: {
      TableName: "daily-table", Key: { provider: { S: day + "#bedrock" } },
      ExpressionAttributeValues: { ":limit": { N: "200" } },
    } });
  }
});
it("distinguishes user and global quota exhaustion before any model call", async () => {
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 1);
  const exhausted = (global: string, user: string) => Object.assign(new Error(), {
    name: "TransactionCanceledException", CancellationReasons: [{ Code: global }, { Code: user }],
  });
  const send = vi.mocked(DynamoDBClient.prototype.send);
  const exhaustedWithCheck = (global: string, user: string, check: string) => Object.assign(new Error(), {
    name: "TransactionCanceledException", CancellationReasons: [{ Code: global }, { Code: user }, { Code: check }],
  });
  send.mockRejectedValueOnce(exhausted("None", "ConditionalCheckFailed"))
    .mockRejectedValueOnce(exhaustedWithCheck("None", "None", "ConditionalCheckFailed"));
  expect(await handler(member)).toMatchObject({ statusCode: 429, body: JSON.stringify({ code: "DAILY_USER_LIMIT" }) });
  expect(send).toHaveBeenCalledTimes(2);
  expect(createModels).not.toHaveBeenCalled();
  send.mockClear();
  send.mockRejectedValueOnce(exhausted("ConditionalCheckFailed", "None"));
  expect((await handler(member)).statusCode).toBe(410);
  expect(send).toHaveBeenCalledTimes(1);
  expect(createModels).not.toHaveBeenCalled();
  send.mockClear();
  send.mockRejectedValueOnce(exhausted("None", "ConditionalCheckFailed"))
    .mockRejectedValueOnce(exhaustedWithCheck("ConditionalCheckFailed", "None", "ConditionalCheckFailed"));
  expect((await handler(member)).statusCode).toBe(410);
  expect(createModels).not.toHaveBeenCalled();
});
it("lets only an administrator-exempted account continue past the personal cap", async () => {
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 1);
  const cancelled = (...codes: string[]) => Object.assign(new Error(), {
    name: "TransactionCanceledException", CancellationReasons: codes.map(Code => ({ Code })),
  });
  const send = vi.mocked(DynamoDBClient.prototype.send);
  send.mockRejectedValueOnce(cancelled("None", "ConditionalCheckFailed"));
  expect((await handler(member)).statusCode).toBe(200);
  expect(send).toHaveBeenCalledTimes(3);
  const transaction = (index: number) => {
    const cmd = send.mock.calls[index][0];
    if (!(cmd instanceof TransactWriteItemsCommand)) throw new Error("Expected a transaction");
    return cmd.input.TransactItems!;
  };
  const first = transaction(0), retry = transaction(1);
  expect(retry).toHaveLength(3);
  expect(retry[0]).toEqual(first[0]);
  expect(retry[1].Update?.Key).toEqual(first[1].Update?.Key);
  expect(retry[1].Update?.ConditionExpression).toBeUndefined();
  expect(retry[1].Update?.ExpressionAttributeValues).not.toHaveProperty(":limit");
  expect(retry[1].Update?.UpdateExpression).toBe("SET expiresAt = :expiry ADD attempts :one");
  const userKey = createHash("sha256").update("registered-user").digest("hex");
  expect(retry[2].ConditionCheck).toEqual({
    TableName: "daily-table", Key: { provider: { S: "quota-exempt#" + userKey } },
    ConditionExpression: "#enabled = :enabled", ExpressionAttributeNames: { "#enabled": "enabled" },
    ExpressionAttributeValues: { ":enabled": { BOOL: true } },
  });
  // Global cap errors and other failures never trigger the exemption retry.
  send.mockClear();
  send.mockRejectedValueOnce(cancelled("ConditionalCheckFailed", "ConditionalCheckFailed"));
  expect((await handler(member)).statusCode).toBe(410);
  send.mockRejectedValueOnce(cancelled("None", "TransactionConflict"));
  expect((await handler(member)).statusCode).toBe(503);
  send.mockRejectedValueOnce(new Error("down"));
  expect((await handler(member)).statusCode).toBe(503);
  expect(send).toHaveBeenCalledTimes(3);
  // Retry failures: other cancellation and outage are 503.
  send.mockClear();
  send.mockRejectedValueOnce(cancelled("None", "ConditionalCheckFailed"))
    .mockRejectedValueOnce(cancelled("None", "None", "TransactionConflict"));
  expect((await handler(member)).statusCode).toBe(503);
  send.mockRejectedValueOnce(cancelled("None", "ConditionalCheckFailed")).mockRejectedValueOnce(new Error("down"));
  expect((await handler(member)).statusCode).toBe(503);
  expect(send).toHaveBeenCalledTimes(4);
  expect(createModels).toHaveBeenCalledTimes(1);
});
it("rechecks the deadline before the exemption retry", async () => {
  enablePublic();
  const clock = vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 1);
  const send = vi.mocked(DynamoDBClient.prototype.send);
  send.mockImplementationOnce(async () => {
    clock.mockReturnValue(EVENT_END_MS);
    throw Object.assign(new Error(), { name: "TransactionCanceledException",
      CancellationReasons: [{ Code: "None" }, { Code: "ConditionalCheckFailed" }] });
  });
  expect((await handler(member)).statusCode).toBe(410);
  expect(send).toHaveBeenCalledTimes(1);
});

it("v2 counts a review and analysis separately but charges one daily submission", async () => {
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 1);
  vi.stubEnv("CONVERSATION_REVIEW_THRESHOLD", "0.8");
  const trace = vi.spyOn(console, "info").mockImplementation(() => {});
  const review = vi.fn(async () => ({ purpose: "derive.proportion" }));
  vi.mocked(createModels).mockResolvedValue({
    decide: async () => ({
      purpose: { choice: "compare.rate", confidence: 0.99 },
      time: { choice: "inherit", confidence: 0.99 },
      aggregation: { choice: "unspecified", confidence: 0.99 },
    }),
    review, analyze,
  });
  const request = { ...member, body: JSON.stringify({ ...input, version: 2, phase: "submit" }) };
  expect((await handler(request)).statusCode).toBe(200);
  const send = vi.mocked(DynamoDBClient.prototype.send);
  expect(send).toHaveBeenCalledTimes(3);
  expect(send.mock.calls[0][0]).toMatchObject({ input: { TransactItems: expect.any(Array) } });
  for (const n of [1, 2]) expect(send.mock.calls[n][0]).toMatchObject({ input: {
    Key: { provider: { S: "2027-01-08#bedrock" } },
  } });
  expect(trace).toHaveBeenCalledWith("Conversation route", expect.objectContaining({
    reason: "conflict", calls: { decide: 1, review: 1, analyze: 1 }, finalPurpose: "derive.proportion",
  }));
  expect(JSON.stringify(trace.mock.calls)).not.toContain(input.text);

  send.mockImplementationOnce(async () => ({})).mockImplementationOnce(async () => ({}))
    .mockRejectedValueOnce(Object.assign(new Error(), { name: "ConditionalCheckFailedException" }));
  expect((await handler(request)).statusCode).toBe(410);
  expect(trace).toHaveBeenLastCalledWith("Conversation route", expect.objectContaining({
    reason: "noBudget", calls: { decide: 1, review: 1, analyze: 0 },
  }));
  expect(review).toHaveBeenCalledTimes(2);
  expect(analyze).toHaveBeenCalledTimes(1);
});

it("keeps the daily submission and Bedrock limits when a clarification skips Decisions", async () => {
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 1);
  const resolve = vi.fn(async () => "evening");
  vi.mocked(createModels).mockResolvedValue({ decide, analyze, resolve });
  const request = { ...member, body: JSON.stringify({ version: 2, phase: "submit", text: "夕方は？",
    history: [], need: "clarify", hint: "time", options: ["evening", "unavailable"], base, candidate: base }) };
  const result = await handler(request);
  expect(result.statusCode).toBe(200);
  expect(JSON.parse(result.body)).toMatchObject({ action: "evening" });
  const send = vi.mocked(DynamoDBClient.prototype.send);
  expect(send).toHaveBeenCalledTimes(2);
  expect(send.mock.calls[0][0]).toBeInstanceOf(TransactWriteItemsCommand);
  expect(send.mock.calls[1][0]).toMatchObject({ input: { Key: { provider: { S: "2027-01-08#bedrock" } } } });
  send.mockResolvedValueOnce({} as never).mockRejectedValueOnce(Object.assign(new Error(), { name: "ConditionalCheckFailedException" }));
  expect((await handler(request)).statusCode).toBe(410);
  expect(resolve).toHaveBeenCalledOnce();
  expect(decide).not.toHaveBeenCalled();
});

const synthetic = turn.parse({
  version: 2, text: "なぜ増えた？", base, candidate: base, history: [], phase: "submit",
  need: "explain", purpose: "explain.result", sample: { version: "demo", rain: null, priorRain: null,
    festival: false, sites: [{ id: "17", current: 100, previous: [75, null, 65, 70], hourly: [], departures: null }] },
});
const request = { ...member, body: JSON.stringify(synthetic) };

it("keeps the synthetic Harness private and requires a verified account for its daily quota", async () => {
  vi.stubEnv("TRIAL_TABLE", "test");
  expect((await handler(request)).statusCode).toBe(400);
  vi.stubEnv("STRANDS_ANALYSIS", "fixed");
  expect((await handler({ ...event, body: request.body })).statusCode).toBe(401);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  const result = await handler(request);
  expect(result.statusCode).toBe(200);
  expect(JSON.parse(result.body).analysis).toMatchObject({ version: "demo", focus: "unknown" });
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS);
  expect((await handler(request)).statusCode).toBe(400);
  expect((await handler({ ...guest, body: request.body })).statusCode).toBe(400);
  expect(createModels).not.toHaveBeenCalled();
});

// Apply the conditional increments for the single-item counters, including concurrent requests.
function counters(initial: Record<string, number> = {}) {
  const counts = new Map(Object.entries(initial));
  vi.mocked(DynamoDBClient.prototype.send).mockImplementation(async command => {
    if (!(command instanceof UpdateItemCommand)) throw Error("Unexpected command");
    const { TableName, Key, ExpressionAttributeValues: values, ConditionExpression, UpdateExpression } = command.input;
    const key = TableName + "/" + Key!.provider.S;
    if (!ConditionExpression?.includes("attempts < :limit") || !UpdateExpression?.includes("ADD attempts :one") ||
        values?.[":one"].N !== "1") throw Error("Missing atomic reservation");
    const count = counts.get(key) ?? 0;
    if (count >= Number(values[":limit"].N)) throw Object.assign(Error(), { name: "ConditionalCheckFailedException" });
    counts.set(key, count + 1);
    return {};
  });
  return counts;
}

it("charges once per Harness run, isolates accounts and resets at JST midnight", async () => {
  const now = EVENT_START_MS - 60_000;
  const clock = vi.spyOn(Date, "now").mockReturnValue(now);
  vi.stubEnv("STRANDS_ANALYSIS", "fixed").stubEnv("TRIAL_TABLE", "private")
    .stubEnv("TRIAL_END_MS", String(now + 120_000));
  const counts = counters();
  const results = await Promise.all(Array.from({ length: 4 }, () => handler(request)));
  expect(results.filter(r => r.statusCode === 200)).toHaveLength(3);
  expect(results.find(r => r.statusCode === 429)?.body).toBe(JSON.stringify({ code: "AGENT_DAILY_LIMIT" }));
  const hash = createHash("sha256").update("registered-user").digest("hex");
  expect(Object.fromEntries(counts)).toEqual({ "private/decisions": 4, ["private/2027-01-08#agent#" + hash]: 3 });
  expect((await handler(member)).statusCode).toBe(200);
  const jwt = member.requestContext.authorizer.jwt;
  expect((await handler({ ...request, requestContext: { authorizer: {
    jwt: { ...jwt, claims: { ...jwt.claims, sub: "another-user" } },
  } } })).statusCode).toBe(200);
  clock.mockReturnValue(EVENT_START_MS);
  expect((await handler(request)).statusCode).toBe(200);
  expect(counts.get("private/2027-01-09#agent#" + hash)).toBe(1);
  expect(counts.has("private/bedrock")).toBe(false);
});

it("shares 100 event runs across both routes independently of the 200 Bedrock calls", async () => {
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS);
  const counts = counters({ "event-table/agent": 98, "event-table/bedrock": 199 });
  // Simulate a trusted server-side sample. Public requests still cannot submit samples.
  const route = router.routeTurn;
  vi.spyOn(router, "routeTurn").mockImplementation((t, signal, models, options) =>
    t.text === synthetic.text ? route(synthetic, signal, undefined, { ...options, analysis: "fixed" })
      : route(t, signal, models, options));
  const { sample: _sample, ...question } = synthetic;
  const ask = (actor: typeof guest) => handler({ ...actor, body: JSON.stringify(question) });
  expect((await ask(guest)).statusCode).toBe(200);
  expect(counts.get("event-table/bedrock")).toBe(199);
  expect((await handler(member)).statusCode).toBe(200);
  expect((await handler(guest)).statusCode).toBe(410);
  expect((await ask(member)).statusCode).toBe(200);
  for (const actor of [guest, member]) {
    expect(await ask(actor)).toMatchObject({ statusCode: 429, body: JSON.stringify({ code: "AGENT_EVENT_LIMIT" }) });
  }
  expect(Object.fromEntries(counts)).toEqual({
    "event-table/decisions": 6, "event-table/agent": 100, "event-table/bedrock": 200,
  });
});

it("reserves analysis and Bedrock, never Decisions, for a validated rules-first explanation", async () => {
  enablePublic();
  vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 60000);
  const analyzeOnly = vi.fn(async () => ({ name: "comparePlaces", operation: "compare" }));
  vi.mocked(createModels).mockResolvedValue({ decide, analyze: analyzeOnly });
  const body = { ...synthetic, sample: undefined, analysisOnly: true, conditions: [] };
  const send = (patch: object) => handler({ ...member, body: JSON.stringify({ ...body, ...patch }) });
  for (const patch of [{ phase: "preview" }, { need: "direct" }, { purpose: "read.value" },
    { conditions: undefined }, { sample: synthetic.sample }]) expect((await send(patch)).statusCode).toBe(400);
  expect(createModels).not.toHaveBeenCalled();
  const result = await send({});
  expect(result.statusCode).toBe(200);
  expect(JSON.parse(result.body)).toMatchObject({ agent: "bedrock", need: "explain" });
  expect(decide).not.toHaveBeenCalled();
  expect(analyzeOnly).toHaveBeenCalledOnce();
  const reservations = JSON.stringify(vi.mocked(DynamoDBClient.prototype.send).mock.calls);
  expect(reservations).toContain("#agent#");
  expect(reservations).toContain("#bedrock");
  expect(reservations).toContain("#user#");
  expect(reservations).not.toContain("#decisions");
});

it("meters B-3 only on explicit signed-in daily submissions", async () => {
  const payload = { b3: true, phase: "submit", text: "どっちが多い？",
    history: ["09", "04"].map(id => ({ places: [id], date: "2026-12-24", hour: 11, age: null })) };
  const request = { ...member, body: JSON.stringify(payload) };
  const select = vi.fn(async () => ({ action: { choice: "B", confidence: 1 } }));
  vi.mocked(createDirectDecider).mockImplementation((_config, _arn, _signal, reserve) => async () => {
    await reserve();
    return select();
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 10000);
  enablePublic();
  expect((await handler({ ...request, requestContext: {} })).statusCode).toBe(401);
  for (const patch of [{ phase: "preview" }, { choices: [] }, { history: [] }])
    expect((await handler({ ...request, body: JSON.stringify({ ...payload, ...patch }) })).statusCode).toBe(400);
  clock.mockReturnValue(EVENT_START_MS);
  expect((await handler({ ...guest, body: request.body })).statusCode).toBe(403);
  expect((await handler(request)).statusCode).toBe(403);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  clock.mockReturnValue(EVENT_START_MS - 10000);
  expect(await handler(request)).toMatchObject({ statusCode: 200, body: JSON.stringify({ id: "place:09" }) });
  expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
  expect(vi.mocked(DynamoDBClient.prototype.send).mock.calls[0][0]).toBeInstanceOf(TransactWriteItemsCommand);
  vi.mocked(DynamoDBClient.prototype.send).mockRejectedValueOnce(Object.assign(new Error(), {
    name: "TransactionCanceledException", CancellationReasons: [{ Code: "ConditionalCheckFailed" }],
  }));
  expect((await handler(request)).statusCode).toBe(410);
  expect(select).toHaveBeenCalledOnce();
  expect(createModels).not.toHaveBeenCalled();
});

it("limits assisted suggestions to explicit member submissions and reserves once", async () => {
  const payload = { assist:true, phase:"submit", text:"駅の向こう側" };
  const request = { ...member, body: JSON.stringify(payload) };
  vi.mocked(createDirectDecider).mockImplementation((_config, _arn, _signal, reserve) => async () => {
    await reserve();
    return { card:{confidence:1,choice:"single"}, first:{confidence:1,choice:"04"}, second:{confidence:1,choice:"none"} };
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS - 10000);
  enablePublic();
  expect((await handler({ ...request, requestContext: {} })).statusCode).toBe(401);
  for (const patch of [{ phase:"preview" }, { choices:[] }, { history:[] }])
    expect((await handler({ ...request, body:JSON.stringify({...payload,...patch}) })).statusCode).toBe(400);
  clock.mockReturnValue(EVENT_START_MS);
  expect((await handler({...guest, body:request.body})).statusCode).toBe(403);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  clock.mockReturnValue(EVENT_START_MS - 10000);
  expect(await handler(request)).toMatchObject({ statusCode:200,
    body:JSON.stringify({card:"single",first:"04",second:"none"}) });
  expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
  expect(createModels).not.toHaveBeenCalled();
});

it.each([8, 9])("restricts %i layout questions to daily members and bills one submission", async count => {
  const payload = { assistB:true, phase:"submit", text:"帰りがけの駅北", current:"none", multiple:false,
    ...(count===9 && {answerability:true}) };
  const request = { ...member, body:JSON.stringify(payload) };
  const reply = { card:"single",readiness:"select",showLocation:"ask",showCalendar:"hide",
    showTime:"ask",showAge:"hide",showGender:"hide",multiDay:"no",
    ...(count===9 && {answerability:"clarify"}) };
  const clock = vi.spyOn(Date,"now").mockReturnValue(EVENT_START_MS-10000);
  enablePublic();
  vi.mocked(createDirectDecider).mockImplementation((_config,_arn,_signal,reserve) => async (input,questions) => {
    expect(input).toEqual({text:payload.text,current:"none",multiple:false});
    expect(questions.map(q=>q.name)).toEqual(Object.keys(reply));
    if (count === 9) expect(questions[8].choices.map(c => c.value))
      .toEqual(["direct", "clarify", "reasoning", "unsupported"]);
    await reserve();
    return Object.fromEntries(Object.entries(reply).map(([key,choice])=>[key,{choice,confidence:1}]));
  });
  expect((await handler({...request,requestContext:{}})).statusCode).toBe(401);
  for (const patch of [{history:[]},{phase:"preview"},{current:"custom"},{questions:[]},{answerability:false},{answerability:"direct"}])
    expect((await handler({...request,body:JSON.stringify({...payload,...patch})})).statusCode).toBe(400);
  clock.mockReturnValue(EVENT_START_MS);
  expect((await handler({...guest,body:request.body})).statusCode).toBe(403);
  expect(DynamoDBClient.prototype.send).not.toHaveBeenCalled();
  clock.mockReturnValue(EVENT_START_MS-10000);
  expect(await handler(request)).toMatchObject({statusCode:200,body:JSON.stringify(reply)});
  expect(DynamoDBClient.prototype.send).toHaveBeenCalledOnce();
  expect(createDirectDecider).toHaveBeenCalledOnce();
  expect(createModels).not.toHaveBeenCalled();
});

it("requires the exact layout reply requested by the client", () => {
  const legacy = {assistB:true,phase:"submit",text:"駅北の通行量",current:"none",multiple:false} as const;
  const nine = {...legacy,answerability:true} as const;
  const reply = {card:"single",readiness:"select",showLocation:"ask",showCalendar:"hide",
    showTime:"hide",showAge:"hide",showGender:"hide",multiDay:"no"};
  expect(parseLayoutReply(legacy,reply)).toEqual(reply);
  expect(() => parseLayoutReply(nine,reply)).toThrow();
  for (const value of ["direct","clarify","reasoning","unsupported"]) {
    const extended = {...reply,answerability:value};
    expect(parseLayoutReply(nine,extended)).toEqual(extended);
    expect(() => parseLayoutReply(legacy,extended)).toThrow();
  }
  for (const value of [null,undefined,"unknown",true])
    expect(() => parseLayoutReply(nine,{...reply,answerability:value})).toThrow();
});
