import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { FetchError, JwksValidationError, WaitPeriodNotYetEndedJwkError } from "aws-jwt-verify/error";
import { isEventOpen } from "../api/event-access.js";
import { handler as conversationHandler } from "./lambda.js";
import { maxTurnBytes } from "./contract.js";

export type VerifiedPayload = Record<string, unknown>;
export type VerifyToken = (token: string) => Promise<VerifiedPayload>;

export interface ConversationEvent {
  routeKey: string;
  headers: Record<string, string>;
  requestContext: { authorizer?: { jwt: { claims: VerifiedPayload; scopes: string[] } } };
  body: string;
  isBase64Encoded: false;
}
export type ConversationHandler =
  (event: ConversationEvent, disconnect?: AbortSignal) => Promise<{ statusCode: number; body: string }>;

export interface ConversationServerOptions {
  allowedOrigin: string;
  verify: VerifyToken;
  // The default is the existing Lambda handler. It reads WEB_ORIGIN and CLIENT_ID from the environment.
  handler?: ConversationHandler;
}

class TooLarge extends Error {}

function parseAllowedOrigin(value: string | undefined) {
  if (!value) throw new Error("WEB_ORIGIN is required");
  let url: URL;
  try { url = new URL(value); } catch { throw new Error("WEB_ORIGIN must be an origin"); }
  if (url.origin !== value || url.protocol !== "https:") throw new Error("WEB_ORIGIN must be an origin");
  return value;
}

function send(response: ServerResponse, statusCode: number, origin?: string, extra: Record<string, string> = {}, body?: string) {
  const headers: Record<string, string> = {
    "cache-control": "no-store", "x-content-type-options": "nosniff", ...extra,
  };
  if (origin) {
    headers["access-control-allow-origin"] = origin;
    headers.vary = "Origin";
  }
  if (body !== undefined && !headers["content-type"]) headers["content-type"] = "application/json";
  response.writeHead(statusCode, headers).end(body ?? "");
}

async function readBody(request: IncomingMessage) {
  const declared = request.headers["content-length"];
  if (declared !== undefined && (!/^[0-9]+$/.test(declared) || Number(declared) > maxTurnBytes)) throw new TooLarge();
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const part = chunk as Buffer;
    size += part.length;
    if (size > maxTurnBytes) throw new TooLarge();
    chunks.push(part);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function bearer(value: string | undefined) {
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/.exec(value ?? "");
  return match?.[1];
}

export function createConversationServer(options: ConversationServerOptions) {
  const allowedOrigin = parseAllowedOrigin(options.allowedOrigin);
  const run = options.handler ?? conversationHandler;

  return createServer(async (request, response) => {
    try {
      const eventRoute = request.url === "/event/conversation";
      const testLog = request.url === "/test-log";
      if (!eventRoute && !testLog && request.url !== "/conversation") return send(response, 404);
      const origin = request.headers.origin;
      if (origin !== allowedOrigin) return send(response, 403);
      if (eventRoute && !isEventOpen()) return send(response, 410, origin);

      if (request.method === "OPTIONS") {
        const requested = request.headers["access-control-request-headers"]?.split(",") ?? [];
        if (request.headers["access-control-request-method"] !== "POST" ||
            requested.some(header => !["authorization", "content-type"].includes(header.trim().toLowerCase()))) {
          return send(response, 403);
        }
        return send(response, 204, origin, {
          "access-control-allow-methods": "POST",
          "access-control-allow-headers": "authorization, content-type",
          "access-control-max-age": "600",
        });
      }
      if (request.method !== "POST") return send(response, 405, origin, { allow: "POST, OPTIONS" });
      if (request.headers["content-type"] !== "application/json") return send(response, 400, origin);

      let requestContext: ConversationEvent["requestContext"] = {};
      if (!eventRoute) {
        if (request.headersDistinct.authorization?.length !== 1) return send(response, 401, origin);
        const token = bearer(request.headers.authorization);
        if (!token) return send(response, 401, origin);
        let payload: VerifiedPayload;
        try {
          payload = await options.verify(token);
        } catch (error) {
          // A 401 ends the browser session. Keep it alive during a JWKS outage.
          const unavailable = error instanceof FetchError || error instanceof JwksValidationError ||
            error instanceof WaitPeriodNotYetEndedJwkError;
          return send(response, unavailable ? 503 : 401, origin);
        }
        const scope = payload.scope;
        const scopes = typeof scope === "string" ? scope.split(" ").filter(Boolean) : [];
        requestContext = { authorizer: { jwt: { claims: payload, scopes } } };
      }

      let body: string;
      try { body = await readBody(request); } catch (error) {
        return send(response, error instanceof TooLarge ? 413 : 400, origin);
      }
      if (!body) return send(response, 400, origin);

      const controller = new AbortController();
      response.once("close", () => controller.abort());
      const result = await run({
        routeKey: testLog ? "POST /test-log" : eventRoute ? "POST /event/conversation" : "POST /conversation",
        headers: { origin, "content-type": "application/json" },
        requestContext,
        body,
        isBase64Encoded: false,
      }, controller.signal);
      send(response, result.statusCode, origin, {}, result.body);
    } catch {
      // Never log the token, body or error.
      if (!response.headersSent) send(response, 503, request.headers.origin === allowedOrigin ? allowedOrigin : undefined);
      else response.destroy();
    }
  });
}
