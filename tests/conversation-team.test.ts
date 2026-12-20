import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { DynamoDBClient } from "@aws-sdk/client-dynamodb";
import { handler, reserve } from "../src/conversation/lambda.js";
import { createModels } from "../src/conversation/models.js";

vi.mock("../src/conversation/models.js", () => ({ createModels: vi.fn() }));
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
