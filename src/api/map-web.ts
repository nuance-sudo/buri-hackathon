import { createServer } from "node:http";
import { FetchError, JwksValidationError, WaitPeriodNotYetEndedJwkError } from "aws-jwt-verify/error";
import { EVENT_END_MS, EVENT_START_MS, isEventOpen } from "./event-access.js";
import { ANALYTICS_PATHS } from "./router.js";
import type { createMapCache } from "./map-cache.js";

const guestPaths = new Set(["/locations", "/pedestrian-counts", "/pedestrian-dates", "/weather-hourly",
  "/events", "/location-context", "/transit-stop-hourly", "/location-tram-access", "/transit-network",
  "/forecast", "/map-bootstrap"]);
const paths = new Set([...ANALYTICS_PATHS, "/forecast", "/map-bootstrap"]);

export function createMapServer(options: {
  origin: string;
  verify(token: string): Promise<unknown>;
  readEvents?: () => Promise<string>;
  acquire: ReturnType<typeof createMapCache>;
}) {
  return createServer(async (req, res) => {
    const send = (status: number, body = {}) => res.writeHead(status).end(JSON.stringify(body));
    res.setHeader("cache-control", "no-store");
    res.setHeader("content-type", "application/json; charset=utf-8");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("vary", "Origin, Accept-Encoding");
    try {
      if (!options.origin || req.headers.origin !== options.origin) return send(403);
      res.setHeader("access-control-allow-origin", options.origin);
      res.setHeader("access-control-expose-headers", "x-snapshot-version");
      const target = req.url ?? "";
      const split = target.indexOf("?");
      const raw = split < 0 ? target : target.slice(0, split);
      const guest = raw.startsWith("/event/");
      const path = guest ? raw.slice(6) : raw;
      const events = path === "/event-areas" && options.readEvents;
      if (!events && (guest ? !guestPaths.has(path) && path !== "/status" : !paths.has(path))) return send(404);
      if (req.method === "OPTIONS") {
        const headers = req.headers["access-control-request-headers"]?.split(",") ?? [];
        if (req.headers["access-control-request-method"] !== "GET" ||
            headers.some(h => h.trim().toLowerCase() !== "authorization")) return send(403);
        return res.writeHead(204, {
          "access-control-allow-methods": "GET", "access-control-allow-headers": "authorization",
          "access-control-max-age": "600",
        }).end();
      }
      if (req.method !== "GET") return send(405);
      if (guest) {
        if (process.env.PUBLIC_EVENT !== "burikaigi2027") return send(403);
        const now = Date.now();
        if (path === "/status") return send(200, {
          open: isEventOpen(now), nextChangeMs: Math.max(0, (now < EVENT_START_MS ? EVENT_START_MS : EVENT_END_MS) - now),
        });
        if (!isEventOpen(now)) return send(401);
      } else {
        const token = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(req.headers.authorization ?? "")?.[1];
        if (!token || req.headersDistinct.authorization?.length !== 1) return send(401);
        try { await options.verify(token); }
        catch (error) {
          const unavailable = error instanceof FetchError || error instanceof JwksValidationError ||
            error instanceof WaitPeriodNotYetEndedJwkError;
          return send(unavailable ? 503 : 401);
        }
      }
      if (events) {
        const body = await events();
        return res.writeHead(200).end(body);
      }
      const gzip = req.headers["accept-encoding"]?.split(",").some(item => item.trim().toLowerCase() === "gzip") ?? false;
      const query = new URLSearchParams(split < 0 ? "" : target.slice(split + 1));
      const lease = await options.acquire();
      try {
        const result = await lease.run(path, query, gzip);
        res.writeHead(result.statusCode, result.headers).end(result.body);
      } finally { await lease.release(); }
    } catch (error) {
      console.error("Map request failed", error instanceof Error ? error.name : "unknown");
      if (!res.headersSent) send(503);
      else res.destroy();
    }
  });
}
