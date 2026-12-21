import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:http";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { expect, it, vi } from "vitest";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { buildFixture, exportFabricSnapshot } from "../src/adapters/fixture-builder.js";
import { FABRIC_MANIFEST } from "../src/adapters/storage.js";
import { createLambdaHandler } from "../src/api/lambda.js";
import { digest, openToyamaArchive, parquetFiles } from "../src/api/toyama-archive.js";
import type { AnalyticsService } from "../src/api/types.js";
import { createWebServer } from "../src/api/web-function.js";
import type { ForecastResponse } from "../src/contracts/forecast.js";

// Exercise the same ZIP reader as the deployed API, including checksum checks and DuckDB.
async function syntheticArchive() {
  const root = await mkdtemp(join(tmpdir(), "duckdb-comparison-"));
  const local = join(root, "local");
  const fabric = join(root, "fabric");
  const files: Record<string, Uint8Array> = {};
  try {
    await buildFixture(local);
    await exportFabricSnapshot(local, fabric, { parts: 1 });
    files[FABRIC_MANIFEST] = await readFile(join(fabric, FABRIC_MANIFEST));
    const parts = parquetFiles(JSON.parse(new TextDecoder().decode(files[FABRIC_MANIFEST])));
    for (const path of parts.keys()) files[path] = await readFile(join(fabric, path));
    for (const name of ["gold_mesh_profile", "gold_location_mesh_features", "gold_location_urban_structure",
      "parking-reference", "tram-network"]) {
      files[name + ".json"] = await readFile("data/fixtures/synthetic/lakehouse-extensions/" + name + ".json");
    }
    files["events.json"] = Buffer.from(JSON.stringify({ venues: [], events: [] }));
    const repository = new DuckDBParquetAdapter(local);
    try {
      files["dates.json"] = Buffer.from(JSON.stringify(await repository.listPedestrianDates()));
    } finally {
      await repository.close();
    }
  } finally {
    await rm(root, { recursive: true, force: true });
  }
  return (value: number) => {
    const forecast: ForecastResponse = { days: [{
      day: "2026-05-12", primary: "chronos_small", models: [],
      sites: [{ locationId: "SYN_CAM_01", observations: null, predictions: { latest: Array(24).fill(value) } }],
    }] };
    return zipSync({ ...files, "forecast.json": Buffer.from(JSON.stringify(forecast)) });
  };
}

function generation(bytes: Uint8Array) {
  const hash = digest(bytes);
  const version = "toyama-" + hash.slice(0, 16);
  const open = vi.fn(() => openToyamaArchive(bytes, hash));
  let loading: ReturnType<typeof openToyamaArchive> | undefined;
  const snapshot = () => loading ??= open();
  const service: AnalyticsService = {
    sourceMode: "local-duckdb",
    provider: { getRepository: async () => ({ version, repository: (await snapshot()).repository }) },
    getForecast: async () => (await snapshot()).forecast,
  };
  return { service, version, open, async close() { await (await loading)?.close(); } };
}

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>(done => { resolve = done; });
  return { promise, resolve };
}

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback port");
  return async () => {
    const result = await fetch("http://127.0.0.1:" + address.port + "/map-bootstrap");
    return { status: result.status, version: result.headers.get("x-snapshot-version"), body: await result.text() };
  };
}

async function wave(get: Awaited<ReturnType<typeof listen>>) {
  const started = performance.now();
  const results = await Promise.all([get(), get(), get()]);
  return { results, ms: performance.now() - started };
}

it("serves one pinned DuckDB ZIP per HTTP generation during overlapping map reads", async () => {
  const fixture = await syntheticArchive();
  const bytes = fixture(15);
  const isolated = Array.from({ length: 3 }, () => generation(bytes));
  const handlers = isolated.map(reader => createLambdaHandler(reader.service));
  let index = 0;
  // Simulate three separate Event environments. Both cases include loopback HTTP.
  const event = createServer(async (request, response) => {
    const invoke = handlers[index++ % handlers.length];
    const http = { method: request.method!, path: request.url! };
    const result = await invoke({ requestContext: { http } });
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  const first = generation(bytes);
  const next = generation(fixture(30));
  let active = first.service;
  const web = createWebServer(() => active);
  const release = gate();
  try {
    const getEvent = await listen(event);
    const getWeb = await listen(web);
    const measure = process.env.DUCKDB_WEB_TIMINGS === "1";
    const times = { event: [] as number[], web: [] as number[] };
    for (let i = 0; i <= (measure ? 20 : 1); i++) {
      const reference = await wave(getEvent);
      const candidate = await wave(getWeb);
      for (const result of reference.results) {
        expect(result.status).toBe(200);
        expect(result.version).toBe(first.version);
      }
      expect(candidate.results).toEqual(reference.results);
      times.event.push(reference.ms);
      times.web.push(candidate.ms);
    }
    if (measure) {
      for (const [path, [cold, ...warm]] of Object.entries(times)) {
        warm.sort((a, b) => a - b);
        console.info({ path, zipBytes: bytes.length, cold, p50: (warm[9] + warm[10]) / 2, p95: warm[18] });
      }
    }
    for (const reader of isolated) expect(reader.open).toHaveBeenCalledTimes(1);
    expect(first.open).toHaveBeenCalledTimes(1);

    // Hold the old request between repository selection and forecast lookup.
    const selected = gate();
    const original = active.provider.getRepository;
    vi.spyOn(active.provider, "getRepository").mockImplementationOnce(async () => {
      const previous = await original();
      selected.resolve();
      await release.promise;
      return previous;
    });
    const inFlight = getWeb();
    await Promise.race([
      selected.promise,
      inFlight.then(() => { throw new Error("Expected a repository read before the response"); }),
    ]);
    active = next.service;
    const updated = await getWeb();
    release.resolve();
    const previous = await inFlight;
    expect(previous.version).toBe(first.version);
    expect(updated.version).toBe(next.version);
    const earlier = JSON.parse(previous.body);
    const later = JSON.parse(updated.body);
    expect(earlier.forecast.days[0].sites[0].predictions.latest[0]).toBe(15);
    expect(later.forecast.days[0].sites[0].predictions.latest[0]).toBe(30);
    expect(earlier.counts.items.length).toBeGreaterThan(0);
    expect(later.counts).toEqual(earlier.counts);
    expect(next.open).toHaveBeenCalledTimes(1);
  } finally {
    release.resolve();
    await Promise.all([event, web].map(server => new Promise<void>(resolve => server.close(() => resolve()))));
    await Promise.all([...isolated, first, next].map(reader => reader.close()));
  }
}, 60_000);
