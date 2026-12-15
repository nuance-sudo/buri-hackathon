import { strict as assert } from "node:assert";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { buildFixture } from "../src/adapters/fixture-builder.js";
import { DuckDBParquetAdapter } from "../src/adapters/duckdb-local.js";
import { DeliverySnapshotAdapter, POINTER_KEY, manifestKey, parsePointer, tableKey } from "../src/adapters/delivery-repository.js";
import { FileSnapshotObjectStore } from "../src/adapters/local-snapshot-store.js";
import { readJson, sha256 } from "../src/adapters/storage.js";
import { TABLES } from "../src/contracts/schemas.js";
import { buildAnalytics } from "../src/analytics/build.js";
import { acquisitionDate } from "../src/analytics/lambda.js";
import { activateVersion, publishBundle } from "../src/analytics/publish.js";

const root = mkdtempSync(join(tmpdir(), "analytics-"));
const local = join(root, "local");
const v1 = join(root, "v1");
const v2 = join(root, "v2");
const build = (path: string, version: string) =>
  buildAnalytics(path, version, "2026-06-02T09:00:00+09:00", "toyama-analytics");

beforeAll(async () => {
  await buildFixture(local);
  await build(v1, "v1");
}, 30_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

it("rebuilds identical bytes, matching DuckDB on all keys, values and column types", async () => {
  expect(await build(v1, "v1")).toEqual({
    version: "v1", tables: 12, layers: { locations: 8, location_tram_access: 9, pedestrian_summary: 3 },
  });
  const reference = new DuckDBParquetAdapter(local);
  const actual = await DeliverySnapshotAdapter.load(new FileSnapshotObjectStore(join(v1, "objects")), "v1");
  try {
    for (const name of Object.keys(TABLES)) {
      const rows = await actual.readTable(name);
      assert.deepEqual(rows, await reference.readTable(name), name);
      const keys = rows.map(row => JSON.stringify(TABLES[name].primaryKey.map(key => row[key])));
      expect(new Set(keys).size).toBe(rows.length);
    }
  } finally {
    await reference.close();
  }
  const ledger = readJson<{ http_status: number; content_sha256: string | null }[]>(
    join(v1, "objects/bronze/batches/v1/receipts.json"));
  expect(ledger.filter(row => row.http_status === 404).map(row => row.content_sha256)).toEqual([null, null]);
  await expect(build(v1, "v2")).rejects.toThrow("Different or damaged analytics bundle");
}, 30_000);

it("promotes only verified snapshots and revalidates the target on rollback", async () => {
  await build(v2, "v2");
  const objects = new Map<string, Uint8Array>();
  const store = {
    async getObject(key: string) {
      const bytes = objects.get(key);
      if (!bytes) throw new Error(`Missing: ${key}`);
      return bytes;
    },
    async putImmutable(key: string, bytes: Uint8Array) {
      if (objects.has(key)) assert.deepEqual(objects.get(key), bytes);
      objects.set(key, bytes);
    },
    async replacePointer(key: string, bytes: Uint8Array, expected: string | null) {
      if (current() !== expected) throw new Error("Stale pointer");
      objects.set(key, bytes);
    },
  };
  const current = () => objects.has(POINTER_KEY) ? parsePointer(objects.get(POINTER_KEY)!, POINTER_KEY).version : null;
  const hash1 = sha256(join(v1, "objects", manifestKey("v1")));
  const hash2 = sha256(join(v2, "objects", manifestKey("v2")));
  await publishBundle(store, v1, hash1, null);
  await expect(publishBundle(store, v2, hash1, "v1")).rejects.toThrow("Athena comparison");
  expect(current()).toBe("v1");
  const damaged = tableKey("v2", "dim_location");
  await expect(publishBundle({ ...store, async getObject(key) {
    return key === damaged ? Buffer.from("[]") : store.getObject(key);
  } }, v2, hash2, "v1")).rejects.toThrow(/SHA-256/);
  expect(current()).toBe("v1");
  await publishBundle(store, v2, hash2, "v1");
  expect(current()).toBe("v2");
  await expect(activateVersion(store, "v1", "v1")).rejects.toThrow("Stale pointer");
  await activateVersion(store, "v1", "v2");
  expect(current()).toBe("v1");
  objects.delete(damaged);
  await expect(activateVersion(store, "v2", "v1")).rejects.toThrow("Missing");
  expect(current()).toBe("v1");
}, 20_000);

it("uses the previous JST civil day even across the UTC year boundary", () => {
  expect(acquisitionDate("2026-12-31T18:30:00Z")).toBe("2026-12-31");
});
