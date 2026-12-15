import { once } from "node:events";
import { cp, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import type { Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, expect, it } from "vitest";
import { POINTER_KEY } from "../src/adapters/delivery-repository.js";
import { exportDeliverySnapshot } from "../src/adapters/delivery-snapshot.js";
import { buildFixture } from "../src/adapters/fixture-builder.js";
import { FileSnapshotObjectStore } from "../src/adapters/local-snapshot-store.js";
import { S3SnapshotRepositoryProvider, SnapshotUnavailableError } from "../src/adapters/s3-snapshot.js";
import { startComparisonServer } from "../src/api/web-service.js";
import { createLambdaHandler } from "../src/api/lambda.js";
import { ANALYTICS_PATHS } from "../src/api/router.js";
import type { AnalyticsService } from "../src/api/types.js";
import { createWebServer, parseWebEndpoint } from "../src/api/web-function.js";

const allowedOrigin = "http://127.0.0.1:4174";
const routeQueries = [
  ["/health", ""],
  ["/locations", "locationType=camera&areaId=SYN_A"],
  ["/pedestrian-counts", "locationId=SYN_CAM_01&dateFrom=2026-05-02&dateTo=2026-05-04&hourJst=10"],
  ["/pedestrian-profiles", "locationId=SYN_CAM_01&calendarDayType=weekday"],
  ["/pedestrian-dates", "locationId=SYN_CAM_01&dateFrom=2026-05-02&dateTo=2026-05-04"],
  ["/weather-hourly", "dateFrom=2026-05-04&dateTo=2026-05-04"],
  ["/events", "dateFrom=2026-05-04&dateTo=2026-05-04"],
  ["/location-context", "locationId=SYN_CAM_01&radiusM=500"],
  ["/transit-stop-hourly", "date=2026-05-04&stopId=SYN_STOP_01"],
  ["/location-tram-access", "cameraLocationId=SYN_CAM_01&maxDistanceMeters=200"],
  ["/transit-network", ""],
  ["/mesh-profiles", ""],
] as const;
type Version = "v1" | "v2";
let directory: string;
const servers: Server[] = [];

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "toyama-web-function-"));
  const fixture = join(directory, "parquet");
  await buildFixture(fixture);
  const extensions = "data/fixtures/synthetic/lakehouse-extensions";
  const changedExtensions = join(directory, "changed-extensions");
  await cp(extensions, changedExtensions, { recursive: true });
  const meshPath = join(changedExtensions, "gold_mesh_profile.json");
  const meshes = JSON.parse(await readFile(meshPath, "utf8"));
  const changedMesh = meshes.find((row: { stat_year_label: string; population_total: number | null }) =>
    row.stat_year_label === "R7" && row.population_total === 0);
  changedMesh.population_total = 7;
  changedMesh.population_delta_r3_r7 = 7;
  await writeFile(meshPath, JSON.stringify(meshes));
  for (const version of ["v1", "v2"] as const) {
    await exportDeliverySnapshot(fixture, join(directory, version), {
      version,
      publishedAtJst: "2026-05-06T09:00:00+09:00",
      extensions: { extensions: version === "v1" ? extensions : changedExtensions },
    });
  }
}, 60_000);

afterEach(async () => {
  await Promise.all(servers.splice(0).map(server => new Promise<void>((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve());
  })));
});

afterAll(async () => {
  if (directory) await rm(directory, { recursive: true, force: true });
});

function snapshots() {
  const versions = {
    v1: new FileSnapshotObjectStore(join(directory, "v1")),
    v2: new FileSnapshotObjectStore(join(directory, "v2")),
  };
  let active: Version | undefined;
  return {
    publish(version: Version) { active = version; },
    async getObject(key: string) {
      if (key === POINTER_KEY) {
        if (active) return versions[active].getObject(key);
      } else {
        const version = key.split("/")[1];
        if (version === "v1" || version === "v2") return versions[version].getObject(key);
      }
      throw new SnapshotUnavailableError("Snapshot object is missing");
    },
  };
}

async function transports(store: ReturnType<typeof snapshots>, fixedVersion?: Version) {
  const service: AnalyticsService = {
    sourceMode: "s3",
    allowedOrigin,
    provider: new S3SnapshotRepositoryProvider(store, { fixedVersion }),
  };
  const lambda = createLambdaHandler({
    ...service, provider: new S3SnapshotRepositoryProvider(store, { fixedVersion }),
  });
  const server = createWebServer(service);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  servers.push(server);
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback TCP listener");

  return async (path: string, query = "", method = "GET", origin = allowedOrigin) => {
    const response = await fetch(`http://127.0.0.1:${address.port}${path}?${query}`, {
      method, headers: { origin },
    });
    const reference = await lambda({
      headers: { origin }, rawPath: path, rawQueryString: query,
      requestContext: { requestId: "lambda-request", http: { method, path } },
    });
    expect(response.status, `${method} ${path}?${query}`).toBe(reference.statusCode);
    for (const [name, value] of Object.entries(reference.headers)) {
      expect(response.headers.get(name)).toBe(value);
    }
    const { requestId, ...body } = await response.json();
    const { requestId: referenceId, ...expected } = JSON.parse(reference.body);
    if (referenceId) expect(requestId).toMatch(/^[\da-f-]{36}$/);
    else expect(requestId).toBeUndefined();
    expect(body).toStrictEqual(expected);
    return { response, body };
  };
}

it.each([
  ["127.0.0.1:8080", "127.0.0.1", 8080],
  ["localhost:65535", "localhost", 65535],
  ["runtime.internal:12345", "runtime.internal", 12345],
  ["[::1]:8080", "::1", 8080],
])("parses the Lambda HTTP listen address %s", (value, host, port) => {
  expect(parseWebEndpoint(value)).toEqual({ host, port });
});

it.each([
  "", "http://127.0.0.1:8080", "localhost:80/path", "user@localhost:80", "localhost",
  "127.0.0.1:0", ":80", "localhost:65536", "localhost:-1", "localhost:1.5",
  "localhost:80 ", "localhost:80\n", "::1:8080", "[invalid]:8080", "127.0.0.256:80", "-host:80",
])("rejects an invalid Lambda HTTP listen address %j", value => {
  expect(() => parseWebEndpoint(value)).toThrow("AWS_LAMBDA_HTTP_ENDPOINT");
});

it("matches the Lambda handler on all 12 routes and preserves missing values, TRAM, and extensions", async () => {
  const store = snapshots();
  store.publish("v1");
  const request = await transports(store);
  expect(routeQueries.map(([path]) => path).sort()).toEqual([...ANALYTICS_PATHS].sort());
  for (const [path, query] of routeQueries) {
    const { response, body } = await request(path, query);
    expect(response.status).toBe(200);
    expect(response.headers.get("x-snapshot-version")).toBe("v1");
    if (path === "/pedestrian-counts") {
      expect(body.items.map((row: { passingCount: number | null }) => row.passingCount)).toEqual([null, 0, 15]);
    } else if (path === "/transit-stop-hourly") {
      expect(body.items).toContainEqual(expect.objectContaining({
        hourJst: 11, scheduledDepartures: 2, feedVersion: "SYN_SPECIAL", validityStatus: "valid",
      }));
    } else if (path === "/transit-network") {
      expect(body.items[0]).toMatchObject({ networkId: "SYN_TRAM" });
    } else if (path === "/location-context") {
      expect(body.parkingFacilities[0]).toMatchObject({ id: "SYN_PARK_01" });
    } else if (path === "/mesh-profiles") {
      expect(body.items).toContainEqual(expect.objectContaining({ populationTotal: 0 }));
    }
  }
});

it("matches invalid queries, duplicate parameters, unsupported methods, and missing snapshots", async () => {
  const store = snapshots();
  const request = await transports(store);
  const missing = await request("/health");
  expect(missing.response.status).toBe(503);
  expect(missing.body.error.code).toBe("SNAPSHOT_UNAVAILABLE");
  expect(missing.response.headers.get("x-snapshot-version")).toBeNull();

  store.publish("v1");
  for (const [path] of routeQueries) {
    const invalid = await request(path, "unknown=1");
    expect(invalid.response.status).toBe(400);
    expect(invalid.body.error.code).toBe("INVALID_QUERY_PARAMETER");
    const method = await request(path, "", "POST");
    expect(method.response.status).toBe(405);
    expect(method.response.headers.get("allow")).toBe("GET");
  }
  const duplicate = await request("/pedestrian-counts", "hourJst=10&hourJst=10");
  expect(duplicate.response.status).toBe(400);
  expect(duplicate.body.error.details).toEqual([{ field: "hourJst", reason: "Parameter must occur only once." }]);
  expect((await request("/unknown")).response.status).toBe(404);
  expect((await request("/forecast")).response.status).toBe(404);
  const { response } = await request("/health", "", "GET", "http://127.0.0.1:4175");
  expect(response.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
  expect(response.headers.get("access-control-expose-headers")).toBe("x-snapshot-version");
});

it("follows pointer changes while a fixed version stays pinned during concurrent reads", async () => {
  const store = snapshots();
  const dynamic = await transports(store);
  const fixed = await transports(store, "v1");
  store.publish("v1");
  expect((await dynamic("/health")).body.snapshotVersion).toBe("v1");
  store.publish("v2");
  const results = await Promise.all(routeQueries.map(async ([path, query]) => {
    const [current, pinned] = await Promise.all([dynamic(path, query), fixed(path, query)]);
    if (path === "/mesh-profiles") {
      expect(current.body.items).toContainEqual(expect.objectContaining({ populationTotal: 7 }));
      expect(pinned.body.items).toContainEqual(expect.objectContaining({ populationTotal: 0 }));
    }
    return [current.response.headers.get("x-snapshot-version"), pinned.response.headers.get("x-snapshot-version")];
  }));
  expect(results).toEqual(routeQueries.map(() => ["v2", "v1"]));
  store.publish("v1");
  expect((await dynamic("/health")).body.snapshotVersion).toBe("v1");
});

it("requires the runtime endpoint and never opens an external listener in local mode", async () => {
  const store = snapshots();
  expect(() => startComparisonServer(store, { runtime: true })).toThrow("AWS_LAMBDA_HTTP_ENDPOINT");
  for (const address of ["0.0.0.0:8080", "[::]:8080", "example.org:80"]) {
    expect(() => startComparisonServer(store, { runtime: false, address })).toThrow("loopback");
  }
  store.publish("v1");
  const server = startComparisonServer(store, { runtime: false });
  servers.push(server);
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Missing loopback socket");
  expect(address.address).toBe("127.0.0.1");
  const health = await fetch(`http://127.0.0.1:${address.port}/health`);
  expect(health.status).toBe(200);
  expect(health.headers.get("x-snapshot-version")).toBe("v1");
});
