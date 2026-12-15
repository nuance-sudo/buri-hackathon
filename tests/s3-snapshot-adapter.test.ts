import { cp, mkdtemp, readFile, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { afterAll, beforeAll, expect, it, vi } from "vitest";
import { DELIVERY_TABLES, POINTER_KEY, digest, manifestKey, tableKey, tramNetworkKey } from "../src/adapters/delivery-repository.js";
import type { DeliveryManifest } from "../src/adapters/delivery-repository.js";
import { exportDeliverySnapshot } from "../src/adapters/delivery-snapshot.js";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { FabricLakehouseSnapshotAdapter } from "../src/adapters/fabric-snapshot.js";
import { DEFAULT_SOURCE, buildFixture, exportFabricSnapshot } from "../src/adapters/fixture-builder.js";
import { S3SnapshotRepositoryProvider, SdkS3ObjectStore, SnapshotUnavailableError } from "../src/adapters/s3-snapshot.js";
import type { S3ObjectStore } from "../src/adapters/s3-snapshot.js";
import { handleAnalyticsRequest } from "../src/api/router.js";
import { LocationType } from "../src/contracts/enums.js";
import type { AnalyticsRepository } from "../src/adapters/ports.js";

function encode(value: unknown) {
  return Buffer.from(JSON.stringify(value) + "\n");
}

class MemoryStore implements S3ObjectStore {
  readonly objects = new Map<string, Buffer>();
  readonly getObject = vi.fn(async (key: string) => {
    const body = this.objects.get(key);
    if (!body) throw new SnapshotUnavailableError(`Missing ${key}`);
    return body;
  });

  async publish(directory: string) {
    for (const key of await readdir(directory, { recursive: true })) {
      if (key.endsWith(".json")) this.objects.set(key, await readFile(join(directory, key)));
    }
  }
}

let directory: string;
let local: DuckDBParquetAdapter;
let fabric: FabricLakehouseSnapshotAdapter;
let v1: string;
let v2: string;
let fabricDelivery: string;

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), "toyama-delivery-test-"));
  const fixture = join(directory, "parquet");
  const fabricFixture = join(directory, "fabric");
  await buildFixture(fixture);
  await exportFabricSnapshot(fixture, fabricFixture);
  local = new DuckDBParquetAdapter(fixture);
  fabric = new FabricLakehouseSnapshotAdapter(fabricFixture);
  v1 = join(directory, "v1");
  await exportDeliverySnapshot(fixture, v1, { version: "v1", publishedAtJst: "2026-05-06T09:00:00+09:00" });
  fabricDelivery = join(directory, "fabric-delivery");
  await exportDeliverySnapshot(fabricFixture, fabricDelivery, {
    version: "v1", publishedAtJst: "2026-05-06T09:00:00+09:00", format: "fabric",
  });
  const source = join(directory, "changed-input");
  await cp(DEFAULT_SOURCE, source, { recursive: true });
  const path = join(source, "locations.json");
  const items = JSON.parse(await readFile(path, "utf8"));
  items.find((item: { location_id: string }) => item.location_id === "SYN_CAM_01").display_name = "Synthetic CAM 01 v2";
  await writeFile(path, encode(items));
  const changed = join(directory, "changed-parquet");
  await buildFixture(changed, source);
  v2 = join(directory, "v2");
  await exportDeliverySnapshot(changed, v2, { version: "v2", publishedAtJst: "2026-05-07T09:00:00+09:00",
    extensions: { extensions: "data/fixtures/synthetic/lakehouse-extensions" },
  });
}, 60_000);

afterAll(async () => {
  await Promise.all([local?.close(), fabric?.close()]);
  await rm(directory, { recursive: true, force: true });
});

const queries: ((repository: AnalyticsRepository) => Promise<unknown>)[] = [
  (repo) => repo.getProvenance(),
  (repo) => repo.listLocations(),
  (repo) => repo.listLocations({ locationType: LocationType.CAMERA, areaId: "SYN_A" }),
  (repo) => repo.listLocations({ areaId: "empty" }),
  (repo) => repo.getPedestrianCounts(),
  (repo) => repo.getPedestrianCounts({ locationId: "SYN_CAM_01", dateFrom: "2026-05-02", dateTo: "2026-05-04", hourJst: 10 }),
  (repo) => repo.getPedestrianCounts({ hourJst: 0, coreHoursOnly: true }),
  (repo) => repo.getPedestrianCounts({ hourJst: 0, coreHoursOnly: false }),
  (repo) => repo.getPedestrianMapMonth("2026-05"),
  (repo) => repo.getPedestrianHourlyProfile(),
  (repo) => repo.listPedestrianDates(),
  (repo) => repo.getTransitStopHourly("2026-05-04"),
  (repo) => repo.getTransitStopHourly("2025-01-01"),
  (repo) => repo.getWeatherHourly({ includeAuxiliary: true }),
  (repo) => repo.listEvents({ dateFrom: "2026-05-02" }),
  (repo) => repo.getLocationTramAccess(),
  (repo) => repo.getRippleComparison("SYN_EVENT_01"),
];

it("exports all 12 tables deterministically and matches both Parquet adapters", async () => {
  const repeated = join(directory, "repeat");
  const options = { version: "v1", publishedAtJst: "2026-05-06T09:00:00+09:00" };
  await exportDeliverySnapshot(local.directory, repeated, options);
  await exportDeliverySnapshot(local.directory, repeated, options);

  for (const [path, source] of [[v1, local], [fabricDelivery, fabric]] as const) {
    const store = new MemoryStore();
    await store.publish(path);
    const { repository } = await new S3SnapshotRepositoryProvider(store).getRepository();
    const manifest = JSON.parse(store.objects.get(manifestKey("v1"))!.toString());
    expect(Object.keys(manifest.tables)).toHaveLength(12);
    for (const key of store.objects.keys()) {
      expect(store.objects.get(key)).toEqual(await readFile(join(repeated, key)));
    }
    for (const name of DELIVERY_TABLES) {
      expect(await repository.readTable(name)).toEqual(await source.readTable(name));
    }
    for (const query of queries) {
      expect(await query(repository)).toEqual(await query(source));
    }
  }
}, 60_000);

it("reloads the pointer on every request and switches only after validating the new version", async () => {
  const store = new MemoryStore();
  await store.publish(v1);
  const provider = new S3SnapshotRepositoryProvider(store);
  const first = await provider.getRepository();
  expect(first.version).toBe("v1");
  store.getObject.mockClear();
  expect((await provider.getRepository()).repository).toBe(first.repository);
  expect(store.getObject.mock.calls).toEqual([[POINTER_KEY]]);

  await store.publish(v2);
  const v2Table = tableKey("v2", "dim_location");
  const bytes = store.objects.get(v2Table)!;
  store.objects.delete(v2Table);
  await expect(provider.getRepository()).rejects.toBeInstanceOf(SnapshotUnavailableError);
  store.objects.set(v2Table, bytes);
  const second = await provider.getRepository();
  expect(second.version).toBe("v2");
  const find = (repo: AnalyticsRepository) => repo.listLocations({ locationType: LocationType.CAMERA, areaId: "SYN_A" });
  expect((await find(second.repository)).items[0].displayName).toBe("Synthetic CAM 01 v2");
  expect((await find(first.repository)).items[0].displayName).toBe("Synthetic CAM 01");
  const fixed = new S3SnapshotRepositoryProvider(store, { fixedVersion: "v1" });
  store.objects.delete(POINTER_KEY);
  expect((await fixed.getRepository()).version).toBe("v1");
});

it("shares in-flight table loads and keeps a completed newer snapshot during a slower request", async () => {
  const store = new MemoryStore();
  await store.publish(v1);
  const provider = new S3SnapshotRepositoryProvider(store);
  const slowKey = manifestKey("v1");
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  let started!: () => void;
  const loadingFirst = new Promise<void>((resolve) => { started = resolve; });
  const read = store.getObject.getMockImplementation()!;
  store.getObject.mockImplementation(async (key) => {
    if (key === slowKey) {
      started();
      await gate;
    }
    return read(key);
  });
  const first = provider.getRepository();
  await loadingFirst;
  await store.publish(v2);
  const [second, shared] = await Promise.all([provider.getRepository(), provider.getRepository()]);
  expect(second.repository).toBe(shared.repository);
  expect(store.getObject.mock.calls.filter(([key]) => key === manifestKey("v2"))).toHaveLength(1);
  release();
  expect((await first).version).toBe("v1");
  expect((await provider.getRepository()).repository).toBe(second.repository);
});

function health(provider: S3SnapshotRepositoryProvider) {
  return handleAnalyticsRequest({ method: "GET", path: "/health", query: new URLSearchParams() },
    { provider, sourceMode: "s3" });
}

it("returns 503 for missing pointer, manifest or table", async () => {
  for (const key of [POINTER_KEY, manifestKey("v1"), tableKey("v1", "dim_location")]) {
    const store = new MemoryStore();
    await store.publish(v1);
    store.objects.delete(key);
    const response = await health(new S3SnapshotRepositoryProvider(store));
    expect(response.statusCode).toBe(503);
    expect(JSON.parse(response.body).error.code).toBe("SNAPSHOT_UNAVAILABLE");
  }
});

it.each(["digest", "json", "row count", "timezone", "crs", "schema", "row contract", "invalid pointer"])(
  "returns 500 for invalid %s", async (failure) => {
    const store = new MemoryStore();
    await store.publish(v1);
    const manifestPath = manifestKey("v1");
    const manifest: DeliveryManifest = JSON.parse(store.objects.get(manifestPath)!.toString());
    const entry = manifest.tables.dim_location;
    if (failure === "digest") store.objects.set(entry.key, Buffer.from("[]"));
    if (failure === "json" || failure === "row contract") {
      const rows = JSON.parse(store.objects.get(entry.key)!.toString());
      rows[0].longitude = 181;
      const bytes = failure === "json" ? Buffer.from("{") : encode(rows);
      entry.sha256 = digest(bytes);
      store.objects.set(entry.key, bytes);
    }
    if (failure === "row count") entry.rowCount++;
    if (failure === "timezone") Object.assign(manifest, { timezone: "UTC" });
    if (failure === "crs") Object.assign(manifest, { crs: "EPSG:3857" });
    if (failure === "schema") Object.assign(manifest, { schemaVersion: "9.9.9" });
    if (failure === "invalid pointer") {
      store.objects.set(POINTER_KEY, encode({ version: "v1", manifestKey: "elsewhere.json", publishedAtJst: "2026-05-06T09:00:00+09:00" }));
    }
    store.objects.set(manifestPath, encode(manifest));
    const response = await health(new S3SnapshotRepositoryProvider(store));
    expect(response.statusCode).toBe(500);
    expect(JSON.parse(response.body).error.code).toBe("SNAPSHOT_INTEGRITY_ERROR");
  },
);

it("maps SDK NoSuchKey and HTTP 404 to snapshot unavailability", async () => {
  const client = new S3Client({});
  const send = vi.spyOn(client, "send");
  const store = new SdkS3ObjectStore("snapshot", client);
  send.mockRejectedValueOnce({ name: "NoSuchKey" }).mockRejectedValueOnce({ $metadata: { httpStatusCode: 404 } });
  await expect(store.getObject(POINTER_KEY)).rejects.toBeInstanceOf(SnapshotUnavailableError);
  await expect(store.getObject(POINTER_KEY)).rejects.toBeInstanceOf(SnapshotUnavailableError);
});

it("serves the five PULSE routes and switches from 12 tables to an extended snapshot", async () => {
  const store = new MemoryStore();
  await store.publish(v1);
  const provider = new S3SnapshotRepositoryProvider(store);
  const get = (path: string, query = "") => handleAnalyticsRequest({ method: "GET", path, query: new URLSearchParams(query) },
    { provider, sourceMode: "s3" });
  const contextRoutes = ["/location-context", "/mesh-profiles"];
  for (const path of contextRoutes) {
    const response = await get(path);
    expect(response.statusCode).toBe(200);
    expect(response.headers["x-snapshot-version"]).toBe("v1");
    expect(JSON.parse(response.body)).toMatchObject({ items: [], notes: [expect.stringContaining("準静的都市特徴量")] });
  }
  const legacyTram = await get("/transit-network");
  expect(legacyTram.statusCode).toBe(200);
  expect(JSON.parse(legacyTram.body)).toMatchObject({ items: [], notes: [expect.stringContaining("路線形状が含まれていません")] });
  await store.publish(v2);
  const manifest: DeliveryManifest = JSON.parse(store.objects.get(manifestKey("v2"))!.toString());
  expect(Object.keys(manifest.tables)).toHaveLength(12);
  expect(Object.keys(manifest.extensionTables!)).toHaveLength(3);
  expect(manifest.tramNetwork).toMatchObject({ key: tramNetworkKey("v2"), rowCount: 1 });
  const tram = await get("/transit-network");
  expect(tram.statusCode).toBe(200);
  expect(tram.headers["x-snapshot-version"]).toBe("v2");
  expect(JSON.parse(tram.body)).toMatchObject({
    items: [{ networkId: "SYN_TRAM" }], provenance: [{ contentSha256: manifest.tramNetwork?.sha256 }],
  });
  for (const path of ["/pedestrian-profiles", "/pedestrian-dates", "/weather-hourly", ...contextRoutes]) {
    const response = await get(path);
    expect(response.statusCode).toBe(200);
    expect(response.headers["x-snapshot-version"]).toBe("v2");
    expect(JSON.parse(response.body).items.length).toBeGreaterThan(0);
  }
});

it.each(["digest", "row count", "non-synthetic network"] as const)("rejects a tram network with an invalid %s", async (failure) => {
  const store = new MemoryStore();
  await store.publish(v2);
  const key = manifestKey("v2");
  const manifest: DeliveryManifest = JSON.parse(store.objects.get(key)!.toString());
  const entry = manifest.tramNetwork!;
  if (failure === "row count") {
    entry.rowCount = 2;
  } else {
    const network = JSON.parse(store.objects.get(entry.key)!.toString());
    if (failure === "digest") network.attributionText += " tampered";
    else network.dataClassification = "scheduled";
    const bytes = encode(network);
    if (failure === "non-synthetic network") entry.sha256 = digest(bytes);
    store.objects.set(entry.key, bytes);
  }
  store.objects.set(key, encode(manifest));
  const result = await health(new S3SnapshotRepositoryProvider(store));
  expect(result.statusCode).toBe(500);
  expect(JSON.parse(result.body).error.code).toBe("SNAPSHOT_INTEGRITY_ERROR");
});

it.each(["digest", "row count", "contract", "unknown table"] as const)("rejects an invalid extension %s", async (failure) => {
  const store = new MemoryStore();
  await store.publish(v2);
  const key = manifestKey("v2");
  const manifest: DeliveryManifest = JSON.parse(store.objects.get(key)!.toString());
  const entry = manifest.extensionTables!.gold_mesh_profile;
  if (failure === "row count") entry.rowCount++;
  if (failure === "digest") entry.sha256 = "1".repeat(64);
  if (failure === "unknown table") manifest.extensionTables!.extra = entry;
  if (failure === "contract") {
    const rows = JSON.parse(store.objects.get(entry.key)!.toString());
    rows[0].population_total = -1;
    const bytes = encode(rows);
    entry.sha256 = digest(bytes);
    store.objects.set(entry.key, bytes);
  }
  store.objects.set(key, encode(manifest));
  const result = await health(new S3SnapshotRepositoryProvider(store));
  expect(result.statusCode).toBe(500);
  expect(JSON.parse(result.body).error.code).toBe("SNAPSHOT_INTEGRITY_ERROR");
});
