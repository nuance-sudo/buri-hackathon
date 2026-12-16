import { strict as assert } from "node:assert";
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { DEFAULT_SOURCE } from "../src/adapters/fixture-builder.js";
import { POINTER_KEY, digest, parsePointer } from "../src/adapters/delivery-repository.js";
import type { Row } from "../src/adapters/storage.js";
import { TABLES, column } from "../src/contracts/schemas.js";
import type { LogicalType, TableContract } from "../src/contracts/schemas.js";
import { buildAnalytics } from "../src/analytics/build.js";
import { compareQueryResults, comparisonSql, estimatedQueryUsd, executeQuery, matchesAthenaValue } from "../src/analytics/athena.js";
import type { AthenaAccess, AthenaPage, QueryRecord } from "../src/analytics/athena.js";
import { activateVerified, readTemporaryCredentials, runAnalytics } from "../src/analytics/run.js";
import type { AnalyticsCloud, AnalyticsRunReport } from "../src/analytics/run.js";

const root = mkdtempSync(join(tmpdir(), "analytics-athena-"));
const bucket = "toyama-analytics";
const workgroup = "toyama-pulse-analytics";
const accountId = "000000000000";
const smallTable: TableContract = {
  name: "counts", layer: "silver", primaryKey: ["id"], classificationRule: "", allowedClassifications: [],
  columns: [column("id", "", "integer"), column("value", "", "long", { nullable: true })],
};
const typeNames: Record<LogicalType, string> = {
  string: "varchar", integer: "integer", long: "bigint", double: "double", boolean: "boolean", date: "date",
  timestamp_jst: "timestamp", time_jst: "varchar", string_list: "varchar",
};

function wire(table: TableContract, row: Row) {
  return table.columns.map(column => {
    const value = row[column.name];
    if (value === null) return null;
    if (column.logicalType === "timestamp_jst") return new Date(value as string).toISOString().replace("T", " ").replace("Z", "");
    if (column.logicalType === "string_list") return JSON.stringify(value);
    return String(value);
  });
}

function resultPage(table: TableContract, rows: (string | null)[][], nextToken?: string): AthenaPage {
  return { columns: table.columns.map(column => ({ name: column.name, type: typeNames[column.logicalType] })), rows, nextToken };
}

beforeAll(async () => {
  await buildAnalytics(join(root, "v1"), "v1", "2026-06-02T09:00:00+09:00", bucket);
  const source = join(root, "source");
  cpSync(DEFAULT_SOURCE, source, { recursive: true });
  const locations = JSON.parse(readFileSync(join(source, "locations.json"), "utf8"));
  locations[0].display_name += " updated";
  writeFileSync(join(source, "locations.json"), JSON.stringify(locations));
  await buildAnalytics(join(root, "v2"), "v2", "2026-06-03T09:00:00+09:00", bucket, source);
  await buildAnalytics(join(root, "v3"), "v3", "2026-06-04T09:00:00+09:00", bucket, source);
}, 30_000);
afterAll(() => rmSync(root, { recursive: true, force: true }));

describe("Athena full result comparison", () => {
  it("checks every data row after the 1,000-row API boundary and skips only the first header", async () => {
    const reference = Array.from({ length: 1205 }, (_, id) => ({ id, value: id % 2 ? 0 : null }));
    const all = [smallTable.columns.map(column => column.name), ...reference.map(row => wire(smallTable, row))];
    const tokens: (string | undefined)[] = [];
    let corrupt = false;
    const transport = {
      async results(_query: string, token?: string) {
        tokens.push(token);
        const offset = Number(token ?? 0);
        const rows = structuredClone(all.slice(offset, offset + 1000));
        if (corrupt && offset > 0) rows.at(-1)![1] = "999";
        return resultPage(smallTable, rows, offset + 1000 < all.length ? String(offset + 1000) : undefined);
      },
    };
    expect(await compareQueryResults(transport, "q", smallTable, reference)).toMatchObject({ rows: 1205, pages: 2 });
    expect(tokens).toEqual([undefined, "1000"]);
    corrupt = true;
    await expect(compareQueryResults(transport, "q", smallTable, reference)).rejects.toThrow("counts[1204].value");
  });

  it("rejects repeated pagination tokens, wrong types, duplicate keys, and missing rows", async () => {
    const reference = [{ id: 1, value: 0 }, { id: 2, value: null }];
    const repeat = { async results(_query: string, token?: string) {
      return resultPage(smallTable, token ? [["2", null]] : [["id", "value"], ["1", "0"]], "same");
    } };
    await expect(compareQueryResults(repeat, "q", smallTable, reference)).rejects.toThrow("Repeated");
    const badType = { async results() {
      const page = resultPage(smallTable, [["id", "value"], ["1", "0"], ["2", null]]);
      page.columns[1].type = "varchar";
      return page;
    } };
    await expect(compareQueryResults(badType, "q", smallTable, reference)).rejects.toThrow("types differ");
    await expect(compareQueryResults(repeat, "q", smallTable, [reference[0], reference[0]])).rejects.toThrow("Duplicate");
    const missing = { async results() { return resultPage(smallTable, [["id", "value"], ["1", "0"]]); } };
    await expect(compareQueryResults(missing, "q", smallTable, reference)).rejects.toThrow("row count differs");
  });

  it("preserves NULL, zero, microseconds, JST, exact integers, and unambiguous array elements", () => {
    expect(matchesAthenaValue(null, 0, "long")).toBe(false);
    expect(matchesAthenaValue("0", 0, "long")).toBe(true);
    expect(matchesAthenaValue("9007199254740992", 9007199254740991, "long")).toBe(false);
    expect(matchesAthenaValue("2026-06-01 15:00:00.123456", "2026-06-02T00:00:00.123456+09:00", "timestamp_jst")).toBe(true);
    expect(matchesAthenaValue("2026-06-01 15:00:00.123457", "2026-06-02T00:00:00.123456+09:00", "timestamp_jst")).toBe(false);
    expect(matchesAthenaValue("1.000000001", 1, "double")).toBe(true);
    expect(matchesAthenaValue("", 0, "double")).toBe(false);
    expect(matchesAthenaValue("NaN", 0, "double")).toBe(false);
    expect(matchesAthenaValue("1", true, "boolean")).toBe(false);
    expect(matchesAthenaValue("1", true, "boolean", true)).toBe(true);
    expect(matchesAthenaValue('["a, b","c"]', ["a, b", "c"], "string_list")).toBe(true);
    expect(matchesAthenaValue("[a, b, c]", ["a, b", "c"], "string_list")).toBe(false);
    expect(matchesAthenaValue("[]", [], "string_list")).toBe(true);
    expect(matchesAthenaValue(null, [], "string_list")).toBe(false);
    expect(comparisonSql(TABLES.fact_transit_stop_hourly)).toContain('json_format(CAST("route_ids" AS JSON)) AS "route_ids"');
  });

  it("accepts an empty table only when the header and metadata are present", async () => {
    const transport = { async results() { return resultPage(smallTable, [["id", "value"]]); } };
    expect(await compareQueryResults(transport, "q", smallTable, [])).toMatchObject({ rows: 0, pages: 1 });
    await expect(compareQueryResults({ async results() { return resultPage(smallTable, []); } }, "q", smallTable, [])).rejects.toThrow("header");
  });

  it("limits the observed Emulator temporal metadata exception to an explicit option and still compares dates and times", async () => {
    const table: TableContract = { ...smallTable, columns: [
      column("id", "", "integer"), column("at", "", "timestamp_jst"), column("day", "", "date"),
    ] };
    const reference = [{ id: 1, at: "2026-06-02T00:00:00.123456+09:00", day: "2026-06-02" }];
    let timestamp = "2026-06-01 15:00:00.123456";
    let date = "2026-06-02";
    const transport = { async results() {
      const page = resultPage(table, [["id", "at", "day"], ["1", timestamp, date]]);
      page.columns[1].type = "varchar";
      page.columns[2].type = "varchar";
      return page;
    } };
    await expect(compareQueryResults(transport, "q", table, reference)).rejects.toThrow("types differ");
    expect(await compareQueryResults(transport, "q", table, reference, { acceptEmulatorTemporalVarchar: true }))
      .toMatchObject({ rows: 1, pages: 1 });
    timestamp = "2026-06-01 15:00:00.123457";
    await expect(compareQueryResults(transport, "q", table, reference, { acceptEmulatorTemporalVarchar: true }))
      .rejects.toThrow("value differs");
    timestamp = "2026-06-01 15:00:00.123456";
    date = "2026-06-32";
    await expect(compareQueryResults(transport, "q", table, reference, { acceptEmulatorTemporalVarchar: true }))
      .rejects.toThrow("value differs");
    expect(matchesAthenaValue("2026-02-30", "2026-02-30", "date")).toBe(false);
  });

  it("allows Emulator integer metadata for boolean expressions only with exact boolean values", async () => {
    const table: TableContract = { ...smallTable, columns: [
      column("id", "", "integer"), column("enabled", "", "boolean", { nullable: true }),
    ] };
    const reference = [{ id: 1, enabled: false }, { id: 2, enabled: true }, { id: 3, enabled: null }];
    let actualTrue = "1";
    const transport = { async results() {
      const page = resultPage(table, [["id", "enabled"], ["1", "0"], ["2", actualTrue], ["3", null]]);
      page.columns[1].type = "integer";
      return page;
    } };
    await expect(compareQueryResults(transport, "q", table, reference)).rejects.toThrow("types differ");
    expect(await compareQueryResults(transport, "q", table, reference, { acceptEmulatorBooleans: true }))
      .toMatchObject({ rows: 3, pages: 1 });
    actualTrue = "2";
    await expect(compareQueryResults(transport, "q", table, reference, { acceptEmulatorBooleans: true }))
      .rejects.toThrow("value differs");
  });
});

it("cancels a timed-out query and records its ID, replay token, SQL, and scan estimate", async () => {
  const records: QueryRecord[] = [];
  const stopped: string[] = [];
  const client: AthenaAccess = {
    async start() { return "query-1"; },
    async status() { return { state: "RUNNING", scannedBytes: 10 }; },
    async results() { throw new Error("unexpected results"); },
    async stop(id) { stopped.push(id); },
  };
  await expect(executeQuery(client, {
    label: "timeout", sql: "SELECT 1", database: "pulse_v1", workgroup, output: `s3://${bucket}/query-results/`, attemptId: "attempt",
    timeoutMs: 5, pollMs: 1, maxScannedBytes: 1000, usdPerTb: 5, onChange(record) { records.push(record); },
  })).rejects.toThrow("timed out");
  expect(stopped).toEqual(["query-1"]);
  expect(records.at(-1)).toMatchObject({ queryId: "query-1", sql: "SELECT 1", state: "TIMED_OUT", scannedBytes: 10 });
  expect(records.at(-1)?.clientRequestToken).toMatch(/^[0-9a-f]{64}$/);
  expect(estimatedQueryUsd(1, 5)).toBeCloseTo(0.00005);
  expect(estimatedQueryUsd(10_000_001, 5)).toBeCloseTo(0.000055);
});

function fakeCloud() {
  const objects = new Map<string, Uint8Array>();
  const databases = new Set<string>();
  const queries: { id: string; version: string; table?: string; sql: string; output: string; database: string }[] = [];
  let currentETag: string | null = null;
  let mismatchVersion: string | undefined;
  let rejectPublication = false;
  const cloud: AnalyticsCloud = {
    environment: "test", region: "local", store: {
      async getObject(key) {
        const value = objects.get(key);
        if (!value) throw Object.assign(new Error("Missing object"), { name: "NoSuchKey" });
        return value;
      },
      async putImmutable(key, bytes) {
        if (objects.has(key)) assert.equal(digest(objects.get(key)!), digest(bytes), "immutable conflict");
        objects.set(key, Uint8Array.from(bytes));
      },
      async replacePointer(key, bytes, expectedETag) {
        if (rejectPublication || expectedETag !== currentETag) throw new Error("Pointer precondition failed");
        currentETag = digest(bytes);
        objects.set(key, Uint8Array.from(bytes));
      },
      async list(prefix) { return [...objects.keys()].filter(key => key.startsWith(prefix)); },
      async current() { return objects.has(POINTER_KEY) ? { bytes: objects.get(POINTER_KEY)!, etag: currentETag! } : null; },
    },
    async checkTarget() {},
    async createDatabase(name) {
      if (databases.has(name)) throw new Error("Database already exists; use a new version");
      databases.add(name);
    },
    async createTable() {},
    athena: {
      async start(input) {
        const id = `query-${queries.length + 1}`;
        const version = input.database.slice("pulse_".length);
        const table = /FROM "(\w+)" ORDER BY/.exec(input.sql)?.[1];
        queries.push({ id, version, table, sql: input.sql, output: input.output, database: input.database });
        if (!table) {
          const name = /^CREATE TABLE (\w+)/.exec(input.sql)?.[1];
          objects.set(`gold/${version}/${name}/generated.parquet`, Buffer.from("synthetic test output"));
        }
        return id;
      },
      async status() { return { state: "SUCCEEDED", scannedBytes: 20 }; },
      async results(id, token) {
        const query = queries.find(query => query.id === id)!;
        const table = TABLES[query.table!];
        const reference: Row[] = JSON.parse(readFileSync(join(root, query.version, "objects", "snapshots", query.version,
          "tables", `${table.name}.json`), "utf8"));
        const all = [table.columns.map(column => column.name), ...reference.map(row => wire(table, row))];
        const offset = Number(token ?? "0");
        const rows = all.slice(offset, offset + 100);
        if (query.version === mismatchVersion && table.name === "fact_pedestrian_hourly" && offset > 0) {
          rows.at(-1)![table.columns.findIndex(column => column.name === "passing_count")] = "999999";
        }
        return resultPage(table, rows, offset + 100 < all.length ? String(offset + 100) : undefined);
      },
      async stop() {},
    },
  };
  const options = (version: string) => ({
    bundle: join(root, version), bucket, workgroup, accountId, allowSynthetic: true, pollMs: 0,
  });
  const currentVersion = () => objects.has(POINTER_KEY) ? parsePointer(objects.get(POINTER_KEY)!, POINTER_KEY).version : null;
  const activateOptions = (version: string, expectedETag: string | null) => ({
    version, bucket, workgroup, accountId, expectedETag, maxQueryScannedBytes: 100_000_000,
  });
  return { cloud, objects, databases, queries, options, currentVersion, activateOptions,
    etag: () => currentETag, mismatch: (version: string) => { mismatchVersion = version; },
    rejectPublication: (value: boolean) => { rejectPublication = value; } };
}

it("publishes only after all 12 full-table comparisons, reuses the same input, and explicitly rolls back", async () => {
  const fake = fakeCloud();
  const first = await runAnalytics(fake.cloud, fake.options("v1"));
  expect(first.status).toBe("published");
  expect(first.queries).toHaveLength(16);
  expect(first.tables).toHaveLength(12);
  expect(first.tables.find(table => table.name === "fact_transit_stop_hourly")?.pages).toBe(8);
  expect(first.totalScannedBytes).toBe(320);
  expect(fake.currentVersion()).toBe("v1");
  const before = fake.queries.length;
  expect((await runAnalytics(fake.cloud, fake.options("v1"))).status).toBe("unchanged");
  expect(fake.queries).toHaveLength(before);
  expect(fake.databases.size).toBe(1);
  await expect(runAnalytics(fake.cloud, { ...fake.options("v2"), expectedCurrentETag: "stale" }))
    .rejects.toThrow("pointer changed");
  expect(fake.databases.size).toBe(1);
  expect(fake.queries).toHaveLength(before);
  const stale = fake.etag();
  expect((await runAnalytics(fake.cloud, fake.options("v2"))).status).toBe("published");
  expect(fake.currentVersion()).toBe("v2");
  expect((await runAnalytics(fake.cloud, fake.options("v1"))).status).toBe("verified_inactive");
  expect(fake.currentVersion()).toBe("v2");
  await expect(activateVerified(fake.cloud, fake.activateOptions("v1", stale))).rejects.toThrow("ETag differs");
  await activateVerified(fake.cloud, fake.activateOptions("v1", fake.etag()));
  expect(fake.currentVersion()).toBe("v1");
  expect(fake.etag()).not.toBe(stale);
}, 20_000);

it("keeps the last validated version on a late-page mismatch and blocks reuse of failed CTAS output", async () => {
  const fake = fakeCloud();
  await runAnalytics(fake.cloud, fake.options("v1"));
  const previous = fake.etag();
  fake.mismatch("v2");
  let failed: AnalyticsRunReport | undefined;
  await expect(runAnalytics(fake.cloud, { ...fake.options("v2"), onProgress(report) { failed = report; } })).rejects.toThrow("Athena value differs");
  expect(fake.currentVersion()).toBe("v1");
  expect(fake.etag()).toBe(previous);
  expect(fake.objects.has("runs/v2/athena-verified.json")).toBe(false);
  expect(failed?.status).toBe("failed");
  expect(failed?.queries.length).toBeGreaterThan(4);
  expect([...fake.objects.keys()].some(key => key.startsWith("runs/v2/athena-attempts/"))).toBe(true);
  const queryCount = fake.queries.length;
  await expect(runAnalytics(fake.cloud, fake.options("v2"))).rejects.toThrow("Gold output already exists");
  expect(fake.queries).toHaveLength(queryCount);
}, 20_000);

it("can recover an explicitly selected verified version after publication fails", async () => {
  const fake = fakeCloud();
  await runAnalytics(fake.cloud, fake.options("v1"));
  const previous = fake.etag();
  fake.rejectPublication(true);
  await expect(runAnalytics(fake.cloud, fake.options("v3"))).rejects.toThrow("Pointer precondition");
  expect(fake.currentVersion()).toBe("v1");
  expect(fake.objects.has("runs/v3/athena-verified.json")).toBe(true);
  fake.objects.delete("runs/v3/pointer.json");
  fake.rejectPublication(false);
  await activateVerified(fake.cloud, fake.activateOptions("v3", previous));
  expect(fake.currentVersion()).toBe("v3");
}, 20_000);

function asRealAws(fake: ReturnType<typeof fakeCloud>, version: string): AnalyticsCloud {
  const key = `runs/${version}/athena-verified.json`;
  const verified = JSON.parse(Buffer.from(fake.objects.get(key)!).toString("utf8"));
  Object.assign(verified, { environment: "real-aws", region: "ap-northeast-1", inputFingerprint: "a".repeat(64) });
  fake.objects.set(key, Buffer.from(JSON.stringify(verified) + "\n"));
  return { ...fake.cloud, environment: "real-aws", region: "ap-northeast-1" };
}

function activationRecord(fake: ReturnType<typeof fakeCloud>, version: string) {
  const key = [...fake.objects.keys()].find(item => item.startsWith(`runs/${version}/activation-attempts/`))!;
  return JSON.parse(Buffer.from(fake.objects.get(key)!).toString("utf8"));
}

it("re-compares all 12 live tables before a real-AWS explicit activation and records the queries", async () => {
  const fake = fakeCloud();
  await runAnalytics(fake.cloud, fake.options("v1"));
  await runAnalytics(fake.cloud, fake.options("v2"));
  const real = asRealAws(fake, "v1");
  const before = fake.queries.length;
  const record = await activateVerified(real, fake.activateOptions("v1", fake.etag()));
  expect(fake.currentVersion()).toBe("v1");
  const added = fake.queries.slice(before);
  expect(added).toHaveLength(12);
  expect(new Set(added.map(query => query.table))).toEqual(new Set(Object.keys(TABLES)));
  expect(added.every(query => query.database === "pulse_v1" && query.output.startsWith(`s3://${bucket}/query-results/`))).toBe(true);
  expect(record).toMatchObject({ status: "activated", reverification: "passed", totalScannedBytes: 240 });
  expect(record.queries.map((query: QueryRecord) => query.queryId)).toEqual(added.map(query => query.id));
  expect(record.tables).toHaveLength(12);
  expect(activationRecord(fake, "v1").queries).toHaveLength(12);
});

it("keeps the current version and records the failed queries when the real-AWS re-comparison differs", async () => {
  const fake = fakeCloud();
  await runAnalytics(fake.cloud, fake.options("v1"));
  await runAnalytics(fake.cloud, fake.options("v2"));
  const real = asRealAws(fake, "v1");
  const previous = fake.etag();
  fake.mismatch("v1");
  await expect(activateVerified(real, fake.activateOptions("v1", previous))).rejects.toThrow("Athena value differs");
  expect(fake.currentVersion()).toBe("v2");
  expect(fake.etag()).toBe(previous);
  const record = activationRecord(fake, "v1");
  expect(record).toMatchObject({ status: "failed", reverification: "failed" });
  expect(record.queries.length).toBeGreaterThan(0);
  expect(record.queries.every((query: QueryRecord) => query.queryId)).toBe(true);
  expect(record.totalScannedBytes).toBeGreaterThan(0);
  expect(record.error).toContain("Athena value differs");
});

it("rejects a real-AWS verification whose database differs from the version without querying", async () => {
  const fake = fakeCloud();
  await runAnalytics(fake.cloud, fake.options("v1"));
  await runAnalytics(fake.cloud, fake.options("v2"));
  const real = asRealAws(fake, "v1");
  const key = "runs/v1/athena-verified.json";
  const verified = JSON.parse(Buffer.from(fake.objects.get(key)!).toString("utf8"));
  fake.objects.set(key, Buffer.from(JSON.stringify({ ...verified, database: "pulse_v2" })));
  const before = fake.queries.length;
  await expect(activateVerified(real, fake.activateOptions("v1", fake.etag()))).rejects.toThrow("database differs");
  expect(fake.queries).toHaveLength(before);
  expect(fake.currentVersion()).toBe("v2");
});

it("rejects fixtures on the real-cloud boundary and unsafe budgets before changing the cloud", async () => {
  const fake = fakeCloud();
  await expect(runAnalytics({ ...fake.cloud, environment: "real-aws", region: "ap-northeast-1" }, fake.options("v1")))
    .rejects.toThrow("real-input bundle");
  await expect(runAnalytics(fake.cloud, { ...fake.options("v1"), maxTotalScannedBytes: 1 }))
    .rejects.toThrow("limits");
  await expect(runAnalytics(fake.cloud, { ...fake.options("v1"), timeoutMs: Number.POSITIVE_INFINITY }))
    .rejects.toThrow("timeout");
  expect(fake.databases.size).toBe(0);
  expect(fake.objects.size).toBe(0);
});

it("requires a private, unexpired, explicitly supplied temporary-credentials file", () => {
  const path = join(root, "credentials.json");
  writeFileSync(path, JSON.stringify({ Credentials: {
    AccessKeyId: "synthetic-test-key", SecretAccessKey: "synthetic-test-secret", SessionToken: "synthetic-test-token",
    Expiration: new Date(Date.now() + 3600_000).toISOString(),
  } }), { mode: 0o600 });
  expect(readTemporaryCredentials(path).sessionToken).toBe("synthetic-test-token");
  writeFileSync(path, JSON.stringify({ accessKeyId: "synthetic-test-key", secretAccessKey: "synthetic-test-secret",
    sessionToken: "synthetic-test-token", expiration: "2000-01-01T00:00:00Z" }));
  expect(() => readTemporaryCredentials(path)).toThrow("expired");
});
