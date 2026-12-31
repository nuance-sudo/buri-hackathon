import type { AddressInfo } from "node:net";
import type { Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createMapServer } from "../src/api/map-web.js";

const ORIGIN = "https://map.example.test";
const IN_EVENT = Date.parse("2027-01-09T12:00:00+09:00");
const BEFORE_EVENT = Date.parse("2027-01-08T23:59:59+09:00");
const AFTER_EVENT = Date.parse("2027-01-10T00:00:00+09:00");

let server: Server | undefined;
let base = "";
let acquire: ReturnType<typeof vi.fn>;
let run: ReturnType<typeof vi.fn>;
let release: ReturnType<typeof vi.fn>;
let verify: ReturnType<typeof vi.fn>;
const savedEvent = process.env.PUBLIC_EVENT;

async function start(readEvents?: () => Promise<string>) {
  server = createMapServer({ origin: ORIGIN, verify, acquire, readEvents } as Parameters<typeof createMapServer>[0]);
  await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

const get = (path: string, headers: Record<string, string> = {}) => fetch(base + path, { headers });
const origin = { origin: ORIGIN };
const bearer = { ...origin, authorization: "Bearer good" };

beforeEach(async () => {
  process.env.PUBLIC_EVENT = "burikaigi2027";
  vi.spyOn(Date, "now").mockReturnValue(IN_EVENT);
  run = vi.fn(async () => ({
    statusCode: 200,
    headers: { "content-type": "application/json" },
    body: Buffer.from('{"ok":true}'),
  }));
  release = vi.fn();
  acquire = vi.fn(async () => ({ run, release }));
  verify = vi.fn(async (token: string) => {
    if (token !== "good") throw new Error("invalid token");
    return {};
  });
  await start();
});

afterEach(async () => {
  await new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve()));
  server = undefined;
  vi.restoreAllMocks();
  if (savedEvent === undefined) delete process.env.PUBLIC_EVENT;
  else process.env.PUBLIC_EVENT = savedEvent;
});

describe("map web function", () => {
  it("authenticates GET from the allowed origin and releases the lease", async () => {
    const res = await get("/locations", bearer);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true });
    expect(verify).toHaveBeenCalledWith("good");
    expect(run).toHaveBeenCalledTimes(1);
    expect(release).toHaveBeenCalledTimes(1);
  });

  it("rejects missing, malformed or invalid Authorization without acquiring", async () => {
    for (const headers of [origin, { ...origin, authorization: "Basic good" }, { ...origin, authorization: "Bearer bad" }]) {
      const res = await get("/locations", headers);
      expect(res.status).toBe(401);
    }
    expect(acquire).not.toHaveBeenCalled();
  });

  it("rejects a wrong or missing Origin without acquiring", async () => {
    expect((await get("/locations", { origin: "https://evil.example.test", authorization: "Bearer good" })).status).toBe(403);
    expect((await get("/locations", { authorization: "Bearer good" })).status).toBe(403);
    expect(acquire).not.toHaveBeenCalled();
  });

  it("answers OPTIONS preflight for the allowed origin only", async () => {
    const ok = await fetch(`${base}/locations`, {
      method: "OPTIONS",
      headers: { ...origin, "access-control-request-method": "GET", "access-control-request-headers": "authorization" },
    });
    expect(ok.status).toBeLessThan(300);
    expect(ok.headers.get("access-control-allow-origin")).toBe(ORIGIN);
    expect(ok.headers.get("access-control-allow-methods")).toContain("GET");
    expect(ok.headers.get("access-control-allow-headers")?.toLowerCase()).toContain("authorization");

    const bad = await fetch(`${base}/locations`, {
      method: "OPTIONS",
      headers: { origin: "https://evil.example.test", "access-control-request-method": "GET" },
    });
    expect(bad.status).toBe(403);
    expect(acquire).not.toHaveBeenCalled();
  });

  it("serves event/status to guests", async () => {
    const res = await get("/event/status", origin);
    expect(res.status).toBe(200);
    expect(verify).not.toHaveBeenCalled();
  });

  it("allows guest event/map-bootstrap only during the event day", async () => {
    expect((await get("/event/map-bootstrap", origin)).status).toBe(200);
    for (const now of [BEFORE_EVENT, AFTER_EVENT]) {
      vi.spyOn(Date, "now").mockReturnValue(now);
      acquire.mockClear();
      expect((await get("/event/map-bootstrap", origin)).status).toBeGreaterThanOrEqual(400);
      expect(acquire).not.toHaveBeenCalled();
    }
  });

  it("denies guest map-bootstrap when PUBLIC_EVENT is unset", async () => {
    delete process.env.PUBLIC_EVENT;
    expect((await get("/event/map-bootstrap", origin)).status).toBeGreaterThanOrEqual(400);
    expect(acquire).not.toHaveBeenCalled();
  });

  it("never exposes event/health or event/mesh-profiles", async () => {
    for (const path of ["/event/health", "/event/mesh-profiles"]) {
      expect((await get(path, origin)).status).toBeGreaterThanOrEqual(400);
      expect((await get(path, bearer)).status).toBeGreaterThanOrEqual(400);
    }
    expect(acquire).not.toHaveBeenCalled();
  });

  it("does not let a JWT bypass the guest event period", async () => {
    vi.spyOn(Date, "now").mockReturnValue(AFTER_EVENT);
    const res = await get("/event/map-bootstrap", bearer);
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(acquire).not.toHaveBeenCalled();
  });

  it("passes repeated query parameters through to run", async () => {
    await get("/locations?a=1&a=2&b=x", bearer);
    expect(run).toHaveBeenCalledTimes(1);
    const [path, query, gzip] = run.mock.calls[0] as [string, URLSearchParams, boolean];
    expect(path).toBe("/locations");
    expect(query.getAll("a")).toEqual(["1", "2"]);
    expect(query.get("b")).toBe("x");
    expect(typeof gzip).toBe("boolean");
  });
});

it("gates the optional feed by origin, token and guest hours without opening the forecast", async () => {
  expect((await get("/event-areas", bearer)).status).toBe(404);
  await new Promise<void>(resolve => server!.close(() => resolve()));
  const read = vi.fn(async () => '{"version":1,"rows":[]}');
  await start(read);
  expect((await get("/event-areas", origin)).status).toBe(401);
  expect((await get("/event-areas", { ...bearer, origin:"https://outside.invalid" })).status).toBe(403);
  vi.mocked(Date.now).mockReturnValue(BEFORE_EVENT);
  expect((await get("/event/event-areas", origin)).status).toBe(401);
  expect(read).not.toHaveBeenCalled();
  expect(await (await get("/event-areas", bearer)).json()).toEqual({version:1,rows:[]});
  vi.mocked(Date.now).mockReturnValue(IN_EVENT);
  expect((await get("/event/event-areas", origin)).status).toBe(200);
  read.mockRejectedValueOnce(Error("private"));
  const failed = await get("/event-areas", bearer);
  expect(failed.status).toBe(503);
  expect(await failed.text()).not.toContain("private");
  expect(acquire).not.toHaveBeenCalled();
});
