/// <reference types="vite/client" />
import { DynamoDBClient, TransactWriteItemsCommand } from "@aws-sdk/client-dynamodb";
import { afterEach, expect, it, vi } from "vitest";
import { EVENT_START_MS } from "../src/api/event-access.js";
import { handler } from "../src/conversation/lambda.js";
import { redact, testLogRequest, testDurationMs, type TestLogRequest } from "../src/conversation/test-log.js";
import { createRecorder, sendTestLog } from "../apps/web/src/conversation/test-recorder.js";
import type { SharedSelection } from "../apps/web/src/conversation/selection-state.js";

const startedAt = Date.parse("2026-12-25T18:20:00Z");
const session = { id: "abcd1234ef56", startedAt };
const base = { view: "find", places: ["09"], date: "2026-12-24", age: null,
  area: null, all: false, hour: 11, from: 5, to: 23, metric: "hour", zoom: 0 } as const;
const map = { ...base, revision: 12, version: "demo", places: [{ locationId: "09", displayName: "Hidden" }] } as SharedSelection;
const step = { kind: "submit", before: base, after: base, question: "mail@example.org の前日", answer: "Bearer fake-token" };
const auth = { token: "secret-access", origin: "https://example.org" };
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.useRealTimers(); });

it("checks membership, origin and the public window before writing, without invoking the model", async () => {
  vi.useFakeTimers().setSystemTime(startedAt);
  vi.stubEnv("CLIENT_ID", "client").stubEnv("WEB_ORIGIN", auth.origin).stubEnv("TRIAL_TABLE", "Daily")
    .stubEnv("EVENT_TRIAL_TABLE", "Event").stubEnv("PUBLIC_EVENT", "burikaigi2027");
  const calls: TransactWriteItemsCommand[] = [];
  vi.spyOn(DynamoDBClient.prototype, "send").mockImplementation(async cmd => { calls.push(cmd as TransactWriteItemsCommand); return {}; });
  const event = { routeKey: "POST /test-log", headers: { origin: auth.origin, "content-type": "application/json" },
    requestContext: { authorizer: { jwt: { claims: { token_use: "access", client_id: "client", sub: "private-member" },
      scopes: ["toyama-preview/read"] } } }, body: JSON.stringify({ action: "start" }) };
  expect((await handler({ ...event, requestContext: {} })).statusCode).toBe(401);
  expect((await handler({ ...event, headers: { ...event.headers, origin: "https://wrong.example" } })).statusCode).toBe(403);
  vi.setSystemTime(EVENT_START_MS);
  expect((await handler(event)).statusCode).toBe(403);
  vi.setSystemTime(startedAt);
  const append = { action: "append", ...session, seq: 1, payload: step };
  const request = (body: unknown) => handler({ ...event, body: JSON.stringify(body) });
  for (const payload of [{ ...step, token: "bad" }, { ...step, before: { ...base, token: "bad" } },
    { ...step, kind: "preview" }, { kind: "mark", target: 2 }]) {
    expect((await request({ ...append, payload })).statusCode).toBe(400);
  }
  expect((await request({ ...append, seq: 101 })).statusCode).toBe(400);
  expect((await request({ ...append, startedAt: startedAt - testDurationMs })).statusCode).toBe(410);
  expect(calls).toHaveLength(0);
  const start = await handler(event);
  expect(JSON.parse(start.body)).toEqual({ id: expect.stringMatching(/^[a-f0-9]{12}$/), startedAt });
  expect((await request(append)).statusCode).toBe(200);
  expect((await request({ action: "stop", ...session })).statusCode).toBe(200);
  expect(calls).toHaveLength(3);
  const all = JSON.stringify(calls.map(c => c.input));
  expect(all).toContain("test-day#2026-12-26");
  expect(all).toContain("test-log#abcd1234ef56#1");
  expect(all).toContain(String(startedAt / 1000 + 604800));
  expect(all).not.toMatch(/private-member|fake-token|mail@example|#decisions|#agent/);
  const guard = calls[1].input.TransactItems![0].Update!;
  expect(guard.ConditionExpression).toContain("#owner = :user AND startedAt = :start AND #closed = :no AND #n = :prev");
  vi.mocked(DynamoDBClient.prototype.send).mockRejectedValueOnce(new Error("sensitive"));
  const failed = await request(append);
  for (const [index, expected] of [{reason:"global_daily_limit"}, {reason:"user_daily_limit"}, {}].entries()) {
    vi.mocked(DynamoDBClient.prototype.send).mockRejectedValueOnce(Object.assign(new Error("sensitive"), {
      name: "TransactionCanceledException",
      CancellationReasons: [0, 1, 2].map(i => ({
        Code: i === index ? "ConditionalCheckFailed" : "None", Message: "private-member",
      })),
    }));
    const limited = await handler(event);
    expect(limited.statusCode).toBe(409);
    expect(JSON.parse(limited.body)).toEqual(expected);
  }
  expect(failed.statusCode).toBe(503);
  expect(failed.body).toBe("{}");
});

it("does not open a session just to view the panel or opt out", async () => {
  const send = vi.fn();
  const log = createRecorder(send, vi.fn());
  log.start();
  await Promise.resolve();
  log.stop();
  log.record(map, map, { kind: "manual" });
  await Promise.resolve();
  expect(send).not.toHaveBeenCalled();
});

it("masks common credentials and contact details while preserving dates", () => {
  for (const value of ["https://example.org/?code=code", "パスワード：foo", "Bearer abc", "ＡＢＣ＠ｅｘａｍｐｌｅ．ｊｐ", "090-1111-2222"])
    expect(redact(value)).toBe("[非表示]");
  expect(redact("2026-06-13の11時")).toBe("2026-06-13の11時");
});

it("queues early submissions, marks once, drains before stop and never posts later actions", async () => {
  const rows: TestLogRequest[] = [];
  const update = vi.fn();
  const log = createRecorder(async input => { rows.push(testLogRequest.parse(input)); return session; }, update);
  log.start();
  log.record(map, { ...map, hour: 12 }, { kind: "submit", question: step.question, answer: step.answer });
  log.mark(); log.mark();
  log.record(map, map, { kind: "error", issue: "TimeoutError" });
  log.stop();
  log.record(map, map, { kind: "clear" });
  await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: "stopped", saved: 3, pending: 0 })));
  expect(rows.map(r => r.action)).toEqual(["start", "append", "append", "append", "stop"]);
  expect(rows[1]).toMatchObject({ seq: 1, payload: { before: { places: ["09"] }, after: { hour: 12 } } });
  expect(rows[2]).toMatchObject({ seq: 2, payload: { kind: "mark", target: 1 } });
  expect(JSON.stringify(rows)).not.toMatch(/Hidden|mail@example|fake-token/);
});

it("stops recording on write failure and discards queued data", async () => {
  const send = vi.fn().mockResolvedValueOnce(session).mockRejectedValue(new Error("offline"));
  const update = vi.fn();
  const log = createRecorder(send, update);
  log.start(); log.record(map, map, { kind: "manual" }); log.mark();
  await vi.waitFor(() => expect(update).toHaveBeenLastCalledWith(expect.objectContaining({ status: "failed" })));
  expect(send).toHaveBeenCalledTimes(2);
});

it("uses only the fixed conversation origin and keeps authorization out of payloads", async () => {
  const fetch = vi.fn(async (_url: string, _opts: RequestInit) => Response.json(session));
  vi.stubGlobal("fetch", fetch).stubEnv("VITE_CONVERSATION_ORIGIN", "https://example.org");
  await expect(sendTestLog({ action: "start" }, auth.token)).rejects.toThrow();
  const origin = "https://example.fn.lambda-web.ap-northeast-1.on.aws";
  vi.stubEnv("VITE_CONVERSATION_ORIGIN", origin);
  await sendTestLog({ action: "start" }, auth.token);
  expect(fetch).toHaveBeenCalledOnce();
  expect(fetch).toHaveBeenCalledWith(origin + "/test-log", expect.objectContaining({
    credentials: "omit", redirect: "error", body: '{"action":"start"}',
  }));
});

it("sends test logs only to the same public CloudFront origin as analytics", async () => {
  const fetch = vi.fn(async () => Response.json(session));
  const edge = "https://d123example.cloudfront.net";
  vi.stubGlobal("fetch", fetch).stubEnv("VITE_PUBLIC_SITE", "true")
    .stubEnv("VITE_CONVERSATION_ORIGIN", edge).stubEnv("VITE_API_ORIGIN", "https://d234example.cloudfront.net");
  await expect(sendTestLog({ action: "start" }, auth.token)).rejects.toThrow();
  expect(fetch).not.toHaveBeenCalled();
  vi.stubEnv("VITE_API_ORIGIN", edge);
  await sendTestLog({ action: "start" }, auth.token);
  expect(fetch).toHaveBeenCalledWith(edge + "/test-log", expect.objectContaining({ method: "POST" }));
});
