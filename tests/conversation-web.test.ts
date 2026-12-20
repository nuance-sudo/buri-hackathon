import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { EVENT_START_MS, EVENT_END_MS } from "../src/api/event-access.js";
import { FetchError } from "aws-jwt-verify/error";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createConversationServer, type ConversationEvent, type ConversationHandler,
} from "../src/conversation/web-server.js";

const origin = "https://app.example.com";
const servers: Server[] = [];
afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise(done => server.close(done))));
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

async function start(handler: ConversationHandler, verify = async (token: string) => {
  if (!token.startsWith("good")) throw new Error("bad");
  return { token_use: "access", client_id: "client", scope: `toyama-preview/read ${token}`, sub: token };
}) {
  const server = createConversationServer({ allowedOrigin: origin, verify, handler });
  servers.push(server);
  await new Promise<void>(done => server.listen(0, "127.0.0.1", done));
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const ok: ConversationHandler = async () => ({ statusCode: 200, body: JSON.stringify({ ok: true }) });
const post = (url: string, body: BodyInit = "{}", headers: Record<string, string> = {}) =>
  fetch(`${url}/conversation`, {
    method: "POST", body,
    headers: { origin, "content-type": "application/json", authorization: "Bearer good1", ...headers },
  });

describe("conversation web server", () => {
  it("answers an allowed preflight", async () => {
    const url = await start(ok);
    const res = await fetch(`${url}/conversation`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "Authorization, Content-Type" },
    });
    expect(res.status).toBe(204);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("access-control-allow-headers")).toBe("authorization, content-type");
    expect(res.headers.get("cache-control")).toBe("no-store");
  });

  it("rejects other origins, paths and methods", async () => {
    const url = await start(ok);
    const pre = await fetch(`${url}/conversation`, {
      method: "OPTIONS", headers: { origin: "https://evil.example", "access-control-request-method": "POST" },
    });
    expect(pre.status).toBe(403);
    const unknownHeader = await fetch(`${url}/conversation`, {
      method: "OPTIONS",
      headers: { origin, "access-control-request-method": "POST", "access-control-request-headers": "X-Unexpected" },
    });
    expect(unknownHeader.status).toBe(403);
    expect(pre.headers.get("access-control-allow-origin")).toBeNull();
    expect((await post(url, "{}", { origin: "https://evil.example" })).status).toBe(403);
    expect((await fetch(`${url}/other`, { method: "POST", headers: { origin } })).status).toBe(404);
    expect((await fetch(`${url}/conversation?x=1`, { method: "POST", headers: { origin } })).status).toBe(404);
    expect((await fetch(`${url}/conversation`, { headers: { origin } })).status).toBe(405);
  });

  it("rejects missing or invalid tokens without calling the handler", async () => {
    const handler = vi.fn(ok);
    const url = await start(handler);
    expect((await post(url, "{}", { authorization: "" })).status).toBe(401);
    expect((await post(url, "{}", { authorization: "Basic abc" })).status).toBe(401);
    expect((await post(url, "{}", { authorization: "Bearer bad" })).status).toBe(401);
    expect(handler).not.toHaveBeenCalled();
  });

  it("keeps the session during a JWKS fetch failure and never calls the model", async () => {
    const handler = vi.fn(ok);
    const url = await start(handler, async () => { throw new FetchError("https://example.org", "down"); });
    const response = await post(url);
    expect(response.status).toBe(503);
    expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    expect(handler).not.toHaveBeenCalled();
  });

  it("rejects bad content type, empty body and oversized body", async () => {
    const handler = vi.fn(ok);
    const url = await start(handler);
    expect((await post(url, "{}", { "content-type": "text/plain" })).status).toBe(400);
    expect((await post(url, "")).status).toBe(400);
    expect((await post(url, "x".repeat(16385))).status).toBe(413);
    expect(handler).not.toHaveBeenCalled();
    expect((await post(url, "x".repeat(16384))).status).toBe(200);
  });

  it("passes verified claims and scopes to the handler", async () => {
    let seen: ConversationEvent | undefined;
    const url = await start(async event => { seen = event; return { statusCode: 200, body: "{}" }; });
    const res = await post(url, '{"a":1}');
    expect(res.status).toBe(200);
    expect(res.headers.get("access-control-allow-origin")).toBe(origin);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(seen?.routeKey).toBe("POST /conversation");
    expect(seen?.body).toBe('{"a":1}');
    expect(seen?.headers.origin).toBe(origin);
    expect(seen?.requestContext.authorizer?.jwt.claims.client_id).toBe("client");
    expect(seen?.requestContext.authorizer?.jwt.scopes).toContain("toyama-preview/read");
  });

  it("propagates 410 and hides handler failures", async () => {
    const gone = await start(async () => ({ statusCode: 410, body: "{}" }));
    expect((await post(gone)).status).toBe(410);
    const broken = await start(async () => { throw new Error("secret detail"); });
    const res = await post(broken);
    expect(res.status).toBe(503);
    expect(await res.text()).not.toContain("secret");
  });

  it("isolates concurrent requests", async () => {
    const url = await start(async event => {
      await new Promise(done => setTimeout(done, event.body === "slow" ? 40 : 0));
      const sub = event.requestContext.authorizer?.jwt.claims.sub;
      return { statusCode: 200, body: JSON.stringify({ sub, body: event.body }) };
    });
    const [a, b] = await Promise.all([
      post(url, "slow", { authorization: "Bearer good-a" }),
      post(url, "fast", { authorization: "Bearer good-b" }),
    ]);
    expect(await a.json()).toEqual({ sub: "good-a", body: "slow" });
    expect(await b.json()).toEqual({ sub: "good-b", body: "fast" });
  });
});

it("opens only the explicit event endpoint for unsigned requests during the JST event day", async () => {
  const handler = vi.fn(ok);
  const verify = vi.fn(async () => { throw new Error("must not verify guest token"); });
  const url = await start(handler, verify);
  const eventPost = (body = "{}", requestOrigin = origin) => fetch(url + "/event/conversation", {
    method: "POST", body, headers: { origin: requestOrigin, "content-type": "application/json" },
  });
  const clock = vi.spyOn(Date, "now").mockReturnValue(EVENT_START_MS);
  vi.stubEnv("PUBLIC_EVENT", "");
  expect((await eventPost()).status).toBe(410);
  vi.stubEnv("PUBLIC_EVENT", "burikaigi2027");
  clock.mockReturnValue(EVENT_START_MS - 1);
  expect((await eventPost()).status).toBe(410);
  clock.mockReturnValue(EVENT_START_MS);
  expect((await fetch(url + "/event/conversation", { method: "OPTIONS", headers: {
    origin, "access-control-request-method": "POST", "access-control-request-headers": "content-type",
  } })).status).toBe(204);
  expect((await eventPost("{}", "https://evil.example")).status).toBe(403);
  expect((await eventPost("")).status).toBe(400);
  expect((await eventPost("x".repeat(16385))).status).toBe(413);
  expect((await post(url, "{}", { authorization: "" })).status).toBe(401);
  expect((await eventPost()).status).toBe(200);
  expect(handler).toHaveBeenCalledOnce();
  expect(handler.mock.calls[0][0]).toMatchObject({ routeKey: "POST /event/conversation", requestContext: {} });
  expect(verify).not.toHaveBeenCalled();
  clock.mockReturnValue(EVENT_END_MS);
  expect((await eventPost()).status).toBe(410);
  expect(handler).toHaveBeenCalledOnce();
});
