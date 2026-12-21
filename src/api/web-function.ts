import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { isIP } from "node:net";
import { handleAnalyticsRequest } from "./router.js";
import type { AnalyticsService } from "./types.js";

function validHostname(host: string) {
  if (isIP(host) === 4) return true;
  const name = host.endsWith(".") ? host.slice(0, -1) : host;
  return name.length <= 253 && !/^[0-9.]+$/.test(name) &&
    name.split(".").every(label => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(label));
}

export function parseWebEndpoint(value: string) {
  const endpoint = /^(?:\[([a-f0-9:.]+)\]|([a-z0-9.-]+)):([0-9]{1,5})$/i.exec(value);
  if (!endpoint || endpoint[0] !== value) {
    throw new Error("AWS_LAMBDA_HTTP_ENDPOINT must contain a host and port");
  }
  const [, ipv6, hostname, rawPort] = endpoint;
  const port = Number(rawPort);
  if ((ipv6 ? isIP(ipv6) !== 6 : !validHostname(hostname)) || port < 1 || port > 65535) {
    throw new Error("AWS_LAMBDA_HTTP_ENDPOINT contains an invalid host or port");
  }
  return { host: ipv6 ?? hostname, port };
}

export function createWebServer(source: AnalyticsService | (() => AnalyticsService)) {
  return createServer(async (request, response) => {
    // Pin the repository and forecast to the same generation before the first await.
    const service = typeof source === "function" ? source() : source;
    const target = request.url ?? "/";
    const queryStart = target.indexOf("?");
    const result = await handleAnalyticsRequest({
      method: request.method ?? "GET",
      path: queryStart < 0 ? target : target.slice(0, queryStart),
      query: new URLSearchParams(queryStart < 0 ? "" : target.slice(queryStart + 1)),
      requestId: randomUUID(),
    }, service);
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
}
