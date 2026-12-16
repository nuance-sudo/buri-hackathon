// Exercise the production runner through explicitly isolated AWS Emulator clients.
import assert from "node:assert/strict";
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { Agent } from "node:https";
import { dirname, join, resolve } from "node:path";
import { NodeHttpHandler } from "@smithy/node-http-handler";
import {
  AthenaClient, CreateWorkGroupCommand, GetQueryExecutionCommand, GetQueryResultsCommand,
  GetWorkGroupCommand, StartQueryExecutionCommand, StopQueryExecutionCommand,
} from "@aws-sdk/client-athena";
import { CreateDatabaseCommand, CreateTableCommand, GlueClient } from "@aws-sdk/client-glue";
import {
  CreateBucketCommand, GetObjectCommand, GetPublicAccessBlockCommand, PutPublicAccessBlockCommand, S3Client,
} from "@aws-sdk/client-s3";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { DEFAULT_SOURCE } from "../../dist/adapters/fixture-builder.js";
import { POINTER_KEY, parsePointer } from "../../dist/adapters/delivery-repository.js";
import { TABLES } from "../../dist/contracts/schemas.js";
import { comparisonSql, executeQuery } from "../../dist/analytics/athena.js";
import { buildAnalytics } from "../../dist/analytics/build.js";
import { activateVerified, runAnalytics } from "../../dist/analytics/run.js";
import { AnalyticsStore } from "../../dist/analytics/store.js";

const [port, directory, existingBundle] = process.argv.slice(2);
if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535 || !directory || !existingBundle) {
  throw new Error("Specify the current AWS Emulator port, run directory, and synthetic bundle");
}
const endpoint = `https://127.0.0.1:${port}`;
const ini = readFileSync(join(directory, "emulator_credentials"), "utf8");
const accessKeyId = /^aws_access_key_id\s*=\s*(EMULATOR[0-9A-F]{12})\s*$/m.exec(ini)?.[1];
const secretAccessKey = /^aws_secret_access_key\s*=\s*([0-9A-F]{40})\s*$/m.exec(ini)?.[1];
if (!accessKeyId || !secretAccessKey) throw new Error("Invalid emulator credentials");
for (const key of Object.keys(process.env)) if (key.startsWith("AWS_") || key.startsWith("CDK_")) delete process.env[key];
const region = "us-east-1";
const accountId = "000000000000";
const bucket = "toyama-analytics-runner";
const workgroup = "toyama-pulse-runner";
const httpsAgent = new Agent({ ca: readFileSync(join(directory, "ca.pem")) });
const config = {
  endpoint, region, credentials: { accessKeyId, secretAccessKey }, maxAttempts: 1,
  requestHandler: new NodeHttpHandler({ httpsAgent, connectionTimeout: 3_000, requestTimeout: 30_000 }),
};
const s3 = new S3Client({ ...config, forcePathStyle: true });
const glue = new GlueClient(config);
const athena = new AthenaClient(config);
const sts = new STSClient(config);
for (const client of [s3, glue, athena, sts]) {
  client.middlewareStack.add(next => async args => {
    const { protocol, hostname, port: target } = args.request;
    if (`${protocol}//${hostname}:${target}` !== endpoint) throw new Error("Blocked external request");
    return next(args);
  }, { step: "finalizeRequest", priority: "low", name: "loopbackOnly" });
}

const store = Object.assign(new AnalyticsStore(bucket, s3, accountId), {
  async current() {
    try {
      const value = await s3.send(new GetObjectCommand({ Bucket: bucket, Key: POINTER_KEY, ExpectedBucketOwner: accountId }));
      if (!value.Body || !value.ETag) throw new Error("Missing current pointer body or ETag");
      return { bytes: await value.Body.transformToByteArray(), etag: value.ETag };
    } catch (error) {
      if (["NoSuchKey", "NotFound"].includes(error.name)) return null;
      throw error;
    }
  },
});
let startedQueries = 0;
const resultMetadata = new Map();
const resultRows = new Map();
const arrayQueries = new Map();
const simpleId = /^[A-Za-z0-9_.-]+$/;
const simpleIdArray = /^\[(?:[A-Za-z0-9_.-]+(?:, [A-Za-z0-9_.-]+)*)?\]$/;
const arrayComparisons = new Map(Object.values(TABLES).flatMap(table => {
  const columns = table.columns.filter(column => column.logicalType === "string_list").map(column => column.name);
  if (!columns.length) return [];
  const original = comparisonSql(table);
  let sql = original;
  for (const name of columns) sql = sql.replace(`json_format(CAST("${name}" AS JSON)) AS "${name}"`, `"${name}"`);
  return [[original, { sql, columns }]];
}));

function assertSimpleFixtureIds(bundle, version) {
  for (const table of Object.values(TABLES)) {
    const columns = table.columns.filter(column => column.logicalType === "string_list");
    if (!columns.length) continue;
    const rows = JSON.parse(readFileSync(join(bundle, "objects", "snapshots", version, "tables", `${table.name}.json`), "utf8"));
    for (const row of rows) for (const column of columns) {
      const value = row[column.name];
      assert.ok(value === null || (Array.isArray(value) && value.every(id => typeof id === "string" && simpleId.test(id))),
        "Emulator array compatibility is limited to synthetic fixtures with simple identifiers");
    }
  }
}

const cloud = {
  environment: "emulator", region, store,
  async checkTarget(maxQueryScannedBytes) {
    assert.equal((await sts.send(new GetCallerIdentityCommand({}))).Account, accountId);
    const block = (await s3.send(new GetPublicAccessBlockCommand({ Bucket: bucket }))).PublicAccessBlockConfiguration;
    assert.ok(block?.BlockPublicAcls && block.IgnorePublicAcls && block.BlockPublicPolicy && block.RestrictPublicBuckets);
    const group = (await athena.send(new GetWorkGroupCommand({ WorkGroup: workgroup }))).WorkGroup;
    assert.equal(group?.State, "ENABLED");
    assert.ok(group.Configuration.BytesScannedCutoffPerQuery <= maxQueryScannedBytes);
    assert.equal(group.Configuration.EngineVersion.SelectedEngineVersion, "Athena engine version 3");
  },
  async createDatabase(name, bundleSha256) {
    await glue.send(new CreateDatabaseCommand({ CatalogId: accountId,
      DatabaseInput: { Name: name, Parameters: { toyama_bundle_sha256: bundleSha256 } } }));
  },
  async createTable(database, table) {
    await glue.send(new CreateTableCommand({ CatalogId: accountId, DatabaseName: database, TableInput: table }));
  },
  athena: {
    async start(input) {
      startedQueries++;
      // Emulator 1.0.1246 casts non-empty arrays to integer 0 when asked for JSON.
      // Adapt only the exact known fixture comparison query. Production SQL is unchanged.
      const arrayComparison = arrayComparisons.get(input.sql);
      const sql = arrayComparison?.sql ?? input.sql;
      if (arrayComparison) console.log(`Emulator fixture array projection: ${JSON.stringify({ originalSql: input.sql, executedSql: sql })}`);
      const result = await athena.send(new StartQueryExecutionCommand({
        ClientRequestToken: input.token, QueryString: sql, WorkGroup: input.workgroup,
        QueryExecutionContext: { Database: input.database, Catalog: "AwsDataCatalog" },
        ResultConfiguration: { OutputLocation: input.output, ExpectedBucketOwner: accountId,
          EncryptionConfiguration: { EncryptionOption: "SSE_S3" } },
        ResultReuseConfiguration: { ResultReuseByAgeConfiguration: { Enabled: false } },
      }));
      assert.ok(result.QueryExecutionId);
      if (arrayComparison) arrayQueries.set(result.QueryExecutionId, new Set(arrayComparison.columns));
      return result.QueryExecutionId;
    },
    async status(queryId) {
      const query = (await athena.send(new GetQueryExecutionCommand({ QueryExecutionId: queryId }))).QueryExecution;
      assert.ok(query?.Status?.State);
      return { state: query.Status.State, reason: query.Status.StateChangeReason,
        scannedBytes: query.Statistics?.DataScannedInBytes };
    },
    async results(queryId, nextToken) {
      // Force continuation requests even for the small fixture, including across NULL cells.
      const page = await athena.send(new GetQueryResultsCommand({ QueryExecutionId: queryId, NextToken: nextToken, MaxResults: 100 }));
      const columns = (page.ResultSet?.ResultSetMetadata?.ColumnInfo ?? []).map(column => ({ name: column.Name, type: column.Type }));
      if (nextToken === undefined) resultMetadata.set(queryId, columns);
      const rows = (page.ResultSet?.Rows ?? []).map(row => (row.Data ?? []).map(field => field.VarCharValue ?? null));
      resultRows.set(queryId, [...(resultRows.get(queryId) ?? []), ...(nextToken === undefined ? rows.slice(1) : rows)]);
      const arrayColumns = arrayQueries.get(queryId);
      if (arrayColumns) {
        for (const column of columns) if (arrayColumns.has(column.name)) assert.equal(column.type, "array");
        return {
          columns: columns.map(column => arrayColumns.has(column.name) ? { ...column, type: "varchar" } : column),
          rows: rows.map((row, rowIndex) => row.map((value, index) => {
            if ((nextToken === undefined && rowIndex === 0) || !arrayColumns.has(columns[index].name) || value === null) return value;
            if (!simpleIdArray.test(value)) throw new Error("Unsupported AWS Emulator synthetic identifier array");
            return JSON.stringify(value === "[]" ? [] : value.slice(1, -1).split(", "));
          })),
          nextToken: page.NextToken,
        };
      }
      return {
        columns,
        rows,
        nextToken: page.NextToken,
      };
    },
    async stop(queryId) { await athena.send(new StopQueryExecutionCommand({ QueryExecutionId: queryId })); },
  },
};

const root = join(dirname(resolve(existingBundle)), "analytics-runner");
const options = { bucket, workgroup, accountId, allowSynthetic: true, pollMs: 50, timeoutMs: 15_000 };
const activate = (version, expectedETag) => activateVerified(cloud, {
  version, expectedETag, bucket, workgroup, accountId, maxQueryScannedBytes: 100_000_000,
});
const currentVersion = async () => {
  const current = await store.current();
  assert.ok(current);
  return { ...current, version: parsePointer(current.bytes, POINTER_KEY).version };
};

try {
  assert.equal((await sts.send(new GetCallerIdentityCommand({}))).Account, accountId);
  await s3.send(new CreateBucketCommand({ Bucket: bucket }));
  await s3.send(new PutPublicAccessBlockCommand({ Bucket: bucket, PublicAccessBlockConfiguration: {
    BlockPublicAcls: true, IgnorePublicAcls: true, BlockPublicPolicy: true, RestrictPublicBuckets: true,
  } }));
  await athena.send(new CreateWorkGroupCommand({ Name: workgroup, Configuration: {
    BytesScannedCutoffPerQuery: 100_000_000, EnforceWorkGroupConfiguration: false,
    EngineVersion: { SelectedEngineVersion: "Athena engine version 3" },
    ResultConfiguration: { OutputLocation: `s3://${bucket}/query-results/` },
  } }));
  mkdirSync(root, { recursive: true });
  const firstBundle = join(root, "v1");
  const secondBundle = join(root, "v2");
  const failedBundle = join(root, "v3");
  console.log("TypeScript runner: building the first synthetic candidate");
  await buildAnalytics(firstBundle, "runner_v1", "2026-06-02T09:00:00+09:00", bucket);
  assertSimpleFixtureIds(firstBundle, "runner_v1");
  console.log("TypeScript runner: executing and verifying the first candidate");
  const first = await runAnalytics(cloud, { ...options, bundle: firstBundle, reportPath: join(root, "first-run.json") });
  assert.equal(first.status, "published");
  assert.equal(first.tables.length, 12);
  assert.ok(first.tables.some(table => table.pages > 1), "Expected multiple result pages");
  const firstCurrent = await currentVersion();
  assert.equal(firstCurrent.version, "runner_v1");
  const beforeReplay = startedQueries;
  const replay = await runAnalytics(cloud, { ...options, bundle: firstBundle });
  assert.equal(replay.status, "unchanged");
  assert.equal(startedQueries, beforeReplay, "Same input unexpectedly re-executed Athena queries");
  assert.equal((await currentVersion()).etag, firstCurrent.etag);

  console.log("TypeScript runner: first candidate and unchanged replay passed; verifying the update");
  const changedSource = join(root, "corrected-fixture");
  cpSync(DEFAULT_SOURCE, changedSource, { recursive: true });
  const locationsFile = join(changedSource, "locations.json");
  const locations = JSON.parse(readFileSync(locationsFile, "utf8"));
  locations[0].display_name += " corrected";
  writeFileSync(locationsFile, JSON.stringify(locations) + "\n");
  await buildAnalytics(secondBundle, "runner_v2", "2026-06-02T10:00:00+09:00", bucket, changedSource);
  assertSimpleFixtureIds(secondBundle, "runner_v2");
  const second = await runAnalytics(cloud, { ...options, bundle: secondBundle, reportPath: join(root, "second-run.json") });
  assert.equal(second.status, "published");
  const secondCurrent = await currentVersion();
  assert.equal(secondCurrent.version, "runner_v2");
  const beforeOldReplay = startedQueries;
  assert.equal((await runAnalytics(cloud, { ...options, bundle: firstBundle })).status, "verified_inactive");
  assert.equal(startedQueries, beforeOldReplay);
  assert.equal((await currentVersion()).etag, secondCurrent.etag);

  console.log("TypeScript runner: update passed; checking failure and rollback");
  await buildAnalytics(failedBundle, "runner_v3", "2026-06-02T11:00:00+09:00", bucket, changedSource);
  assertSimpleFixtureIds(failedBundle, "runner_v3");
  const damaged = { ...cloud, athena: { ...cloud.athena, async results(queryId, nextToken) {
    const page = await cloud.athena.results(queryId, nextToken);
    if (nextToken === undefined && page.rows.length > 1) page.rows[1][0] = "injected-mismatch";
    return page;
  } } };
  await assert.rejects(runAnalytics(damaged, { ...options, bundle: failedBundle, reportPath: join(root, "failed-run.json") }),
    /Athena value differs/);
  assert.equal((await currentVersion()).etag, secondCurrent.etag, "Failed comparison changed the active version");
  await assert.rejects(activate("runner_v1", firstCurrent.etag), /Current pointer ETag differs/);
  assert.equal((await currentVersion()).etag, secondCurrent.etag, "Stale rollback changed the active version");
  await activate("runner_v1", secondCurrent.etag);
  const restored = await currentVersion();
  assert.equal(restored.version, "runner_v1");
  await activate("runner_v2", restored.etag);
  assert.equal((await currentVersion()).version, "runner_v2");
  for (const report of [first, second]) console.log(JSON.stringify({
    version: report.version, status: report.status, tables: report.tables, scannedBytes: report.totalScannedBytes,
    queryIds: report.queries.map(query => query.queryId), estimatedAthenaUsd: report.estimatedAthenaUsd,
  }));
  console.log("TypeScript runner: full-page parity, unchanged replay, update, failed comparison, stale ETag, and rollback passed");
} catch (error) {
  if (/Athena (?:column names, order, or types differ|value differs)/.test(error.message)) {
    // Diagnose all table types together; these SELECTs are separate from the failed verification.
    const lastReport = ["failed-run.json", "second-run.json", "first-run.json"].map(file => join(root, file)).find(existsSync);
    if (lastReport) {
      const report = JSON.parse(readFileSync(lastReport, "utf8"));
      const mismatch = /^Athena value differs: ([a-z_]+)\[(\d+)\]\.([a-z_]+)$/.exec(error.message);
      if (mismatch) {
        const [, name, rowIndex, column] = mismatch;
        const query = report.queries.find(item => item.label === `compare:${name}`);
        const table = TABLES[name];
        const columnIndex = table.columns.findIndex(item => item.name === column);
        const candidate = { runner_v1: "v1", runner_v2: "v2", runner_v3: "v3" }[report.version];
        const expected = JSON.parse(readFileSync(join(root, candidate, "objects", "snapshots", report.version, "tables", `${name}.json`), "utf8"));
        console.error(`Synthetic mismatch details: ${JSON.stringify({
          table: name, index: +rowIndex, column, actual: resultRows.get(query.queryId)?.[+rowIndex]?.[columnIndex],
          expected: expected[+rowIndex][column], metadata: resultMetadata.get(query.queryId)?.[columnIndex],
        })}`);
        if (table.columns[columnIndex].logicalType === "string_list") {
          for (const expression of [column, `CAST(${column} AS JSON)`]) {
            try {
              const probe = await executeQuery(cloud.athena, {
                label: `array-diagnostic:${expression}`, sql: `SELECT ${expression} AS value FROM ${name} ORDER BY ${table.primaryKey.join(", ")}`,
                database: report.database, workgroup, output: `s3://${bucket}/query-results/metadata/`,
                attemptId: `${report.attemptId}:array`, maxScannedBytes: 100_000_000, usdPerTb: 5, timeoutMs: 15_000, pollMs: 50,
              });
              await cloud.athena.results(probe.queryId);
              console.error(`Synthetic array diagnostic: ${JSON.stringify({ expression,
                value: resultRows.get(probe.queryId)?.[+rowIndex]?.[0], columns: resultMetadata.get(probe.queryId) })}`);
            } catch (diagnosticError) {
              console.error(`Array diagnostic ${expression}: ${diagnosticError.message}`);
            }
          }
        }
      }
      for (const table of Object.values(TABLES)) {
        try {
          const query = await executeQuery(cloud.athena, {
            label: `metadata:${table.name}`, sql: comparisonSql(table), database: report.database, workgroup,
            output: `s3://${bucket}/query-results/metadata/`, attemptId: `${report.attemptId}:metadata`,
            maxScannedBytes: 100_000_000, usdPerTb: 5, timeoutMs: 15_000, pollMs: 50,
          });
          const page = await cloud.athena.results(query.queryId);
          resultMetadata.set(`metadata:${table.name}`, page.columns);
        } catch (diagnosticError) {
          console.error(`Metadata diagnostic ${table.name}: ${diagnosticError.message}`);
        }
      }
    }
  }
  console.error(`Athena result metadata: ${JSON.stringify([...resultMetadata])}`);
  // The harness deletes its temporary directory; keep query IDs, SQL and failures in its retained log.
  for (const file of ["first-run.json", "second-run.json", "failed-run.json"]) {
    const path = join(root, file);
    if (existsSync(path)) console.error(`${file}: ${readFileSync(path, "utf8")}`);
  }
  throw error;
} finally {
  for (const client of [s3, glue, athena, sts]) client.destroy();
  httpsAgent.destroy();
}
