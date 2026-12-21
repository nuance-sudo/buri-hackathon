import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { readFile } from "node:fs/promises";
import { createServer } from "node:http";
import { digest, openToyamaArchive } from "../dist/api/toyama-archive.js";
import { createLambdaHandler } from "../dist/api/lambda.js";
import { createWebServer } from "../dist/api/web-function.js";
import { handleAnalyticsRequest } from "../dist/api/router.js";
import assert from "node:assert/strict";

const token = randomUUID();
const PATH = "/map-bootstrap";
const PARALLEL = 3;

function nearestRank(sorted, p) {
  return sorted[Math.max(0, Math.ceil((p / 100) * sorted.length) - 1)];
}

function median(sorted) {
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

function summarize(samples, bytes) {
  const sorted = [...samples].sort((a, b) => a - b);
  return {
    trials: samples.length,
    bytes,
    medianMs: median(sorted),
    p95Ms: nearestRank(sorted, 95),
  };
}

async function runGroup(get, count) {
  const start = performance.now();
  const responses = await Promise.all(Array.from({ length: count }, () => get(PATH)));
  return { ms: performance.now() - start, responses };
}

async function measureMap(get, rounds = 20) {
  assert.ok(Number.isInteger(rounds) && rounds > 0, "rounds must be a positive integer");
  assert.equal(typeof get, "function", "get must be a function");

  const { ms: firstMs, responses: [first] } = await runGroup(get, 1);
  assert.equal(first.version, version);
  assert.equal(first.status, 200);
  assert.equal(typeof first.body, "string");
  const expected = { version: first.version, body: first.body };
  const bodyBytes = Buffer.byteLength(first.body);

  const measure = async (count) => {
    const samples = [];
    for (let i = 0; i < rounds; i += 1) {
      const { ms, responses } = await runGroup(get, count);
      samples.push(ms);
      for (const r of responses) {
        assert.equal(r.status, 200);
        assert.equal(r.version, expected.version);
        assert.ok(r.body === expected.body, "map response changed");
      }
    }
    return summarize(samples, bodyBytes * count * rounds);
  };

  // Rotate through all readers before measuring reuse.
  const { responses } = await runGroup(get, PARALLEL);
  for (const r of responses) {
    assert.ok(r.status === 200 && r.version === expected.version && r.body === expected.body);
  }
  const single = await measure(1);
  const parallel3 = await measure(PARALLEL);
  return { firstMs, sha256: digest(Buffer.from(first.body)), version: expected.version, bodyBytes, single, parallel3 };
}

// A single immutable ZIP for this run. Only expose the benchmark path on loopback.
const [file, sha, mode] = process.argv.slice(2);
assert.ok(["event", "web", "web3", "cached"].includes(mode), "expected ZIP SHA256 event|web|web3|cached");
const bytes = await readFile(file);
assert.equal(digest(bytes), sha);
const version = "toyama-" + sha.slice(0, 16);
const snapshots = [];
const readers = Array.from({ length: mode === "event" || mode === "web3" ? 3 : 1 }, (_, i) => {
  const open = () => snapshots[i] ??= openToyamaArchive(bytes, sha);
  return {
    sourceMode: "local-duckdb",
    provider: { getRepository: async () => ({ version, repository: (await open()).repository }) },
    getForecast: async () => (await open()).forecast,
  };
});
let next = 0;
const select = () => readers[next++ % readers.length];
const web = createWebServer(select).listeners("request")[0];
const handlers = readers.map(createLambdaHandler);
let cached;
const server = createServer(async (req, res) => {
  if (req.headers.authorization !== token || req.url !== PATH || req.method !== "GET") return res.writeHead(404).end();
  if (mode === "web" || mode === "web3") return web(req, res);
  const http = { method: "GET", path: PATH };
  const result = mode === "event"
    ? await handlers[next++ % handlers.length]({ requestContext: { http } })
    : await (cached ??= handleAnalyticsRequest({ ...http, query: new URLSearchParams() }, readers[0]));
  res.writeHead(result.statusCode, result.headers).end(result.body);
});
server.listen(0, "127.0.0.1");
await once(server, "listening");
try {
  const get = async path => {
    const r = await fetch("http://127.0.0.1:" + server.address().port + path, { headers: { authorization: token } });
    return { status: r.status, version: r.headers.get("x-snapshot-version"), body: await r.text() };
  };
  const result = await measureMap(get, Number(process.argv[5] ?? 20));
  console.log(JSON.stringify({ mode, ...result, opens: snapshots.length, maxRSSKiB: process.resourceUsage().maxRSS }));
} finally {
  server.close();
  await Promise.all(snapshots.map(async pending => (await pending).close()));
}
