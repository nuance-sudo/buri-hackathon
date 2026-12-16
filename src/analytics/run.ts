import { strict as assert } from "node:assert";
import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, readdirSync, realpathSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import {
  AthenaClient, GetQueryExecutionCommand, GetQueryResultsCommand, GetWorkGroupCommand,
  StartQueryExecutionCommand, StopQueryExecutionCommand,
} from "@aws-sdk/client-athena";
import { CreateDatabaseCommand, CreateTableCommand, GlueClient } from "@aws-sdk/client-glue";
import {
  GetBucketLocationCommand, GetObjectCommand, GetPublicAccessBlockCommand, HeadBucketCommand, S3Client,
} from "@aws-sdk/client-s3";
import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import { DeliverySnapshotAdapter, POINTER_KEY, digest, parsePointer } from "../adapters/delivery-repository.js";
import type { DeliveryManifest, SnapshotPointer } from "../adapters/delivery-repository.js";
import { FileSnapshotObjectStore } from "../adapters/local-snapshot-store.js";
import type { SnapshotManifest } from "../adapters/ports.js";
import { readJson, sha256 } from "../adapters/files.js";
import { DataClassification } from "../contracts/enums.js";
import { TABLES, columnMetadata } from "../contracts/schemas.js";
import { compareQueryResults, comparisonSql, executeQuery } from "./athena.js";
import type { AthenaAccess, QueryRecord, QueryStatus } from "./athena.js";
import { analyticsPlan } from "./catalog.js";
import { activateVersion, publishUploaded } from "./publish.js";
import { AnalyticsStore } from "./store.js";

const TOKYO = "ap-northeast-1";
const FORMAT = "toyama-pulse-athena-verification-v1";
type Plan = ReturnType<typeof analyticsPlan>;
type Current = { bytes: Uint8Array; etag: string };

export interface AnalyticsCloud {
  environment: "real-aws" | "emulator" | "test";
  region: string;
  store: Pick<AnalyticsStore, "getObject" | "putImmutable" | "replacePointer" | "list"> & {
    current(): Promise<Current | null>;
  };
  athena: AthenaAccess;
  checkTarget(maxQueryScannedBytes: number): Promise<void>;
  createDatabase(name: string, bundleSha256: string): Promise<void>;
  createTable(database: string, table: Plan["silver"][number]): Promise<void>;
}

export interface AnalyticsRunOptions {
  bundle: string;
  bucket: string;
  workgroup: string;
  accountId: string;
  /** Pin the current version before a scheduled job reads and builds its inputs. */
  expectedCurrentETag?: string;
  maxQueryScannedBytes?: number;
  maxTotalScannedBytes?: number;
  usdPerTb?: number;
  timeoutMs?: number;
  pollMs?: number;
  /** Available to injected test/emulator ports only; the real AWS CLI rejects fixtures. */
  allowSynthetic?: boolean;
  signal?: AbortSignal;
  reportPath?: string;
  onProgress?: (report: AnalyticsRunReport) => void;
}

type Comparison = Awaited<ReturnType<typeof compareQueryResults>>;
export interface AnalyticsRunReport {
  format: typeof FORMAT;
  attemptId: string;
  version: string;
  environment: AnalyticsCloud["environment"];
  region: string;
  accountId: string;
  bucket: string;
  workgroup: string;
  database: string;
  pointer: SnapshotPointer;
  bundleSha256: string;
  verifiedManifestSha256: string;
  inputFingerprint?: string;
  input?: unknown;
  tableCoverage?: unknown;
  startedAt: string;
  finishedAt?: string;
  status: "running" | "verified" | "published" | "unchanged" | "verified_inactive" | "failed";
  previousVersion: string | null;
  previousETag: string | null;
  limits: { maxQueryScannedBytes: number; maxTotalScannedBytes: number; maxQueries: number; usdPerTb: number };
  queries: QueryRecord[];
  tables: Comparison[];
  totalScannedBytes: number;
  estimatedAthenaUsd: number;
  costNote: string;
  error?: string;
}

function missing(error: unknown): boolean {
  return error instanceof Error && ["NoSuchKey", "NotFound"].includes(error.name);
}

async function optionalObject(store: AnalyticsCloud["store"], key: string) {
  try { return await store.getObject(key); }
  catch (error) { if (missing(error)) return null; throw error; }
}

function assertVersion(version: string) {
  if (!/^[a-z0-9][a-z0-9_]{0,47}$/.test(version)) throw new Error("Invalid analytics version");
}

async function inspectBundle(directory: string, bucket: string, allowSynthetic: boolean) {
  const root = realpathSync(resolve(directory));
  const objects = join(root, "objects");
  const pointer = parsePointer(readFileSync(join(objects, POINTER_KEY)), POINTER_KEY);
  assertVersion(pointer.version);
  const manifest = readJson<SnapshotManifest & {
    version: string; publishedAtJst: string; inputFingerprint?: string; input?: unknown; tableCoverage?: unknown;
  }>(join(objects, "runs", pointer.version, "manifest.json"));
  assert.equal(manifest.version, pointer.version, "Run and delivery versions differ");
  assert.equal(manifest.publishedAtJst, pointer.publishedAtJst, "Run publication timestamp differs");
  const classifications = Array.isArray(manifest.data_classification) ? manifest.data_classification : [manifest.data_classification];
  if (!allowSynthetic && (classifications.includes(DataClassification.SYNTHETIC_FIXTURE) ||
      !manifest.inputFingerprint || !/^[a-f0-9]{64}$/.test(manifest.inputFingerprint) || !manifest.input)) {
    throw new Error("Real AWS analytics requires a real-input bundle with its input inventory");
  }
  const plan = readJson<Plan>(join(root, "plan.json"));
  assert.deepEqual(plan, analyticsPlan(bucket, pointer.version, manifest.generation), "Plan differs from the registered analytics SQL");
  const delivery = readFileSync(join(objects, pointer.manifestKey));
  const declaration = JSON.parse(delivery.toString("utf8")) as DeliveryManifest;
  const reader = await DeliverySnapshotAdapter.load(new FileSnapshotObjectStore(objects), pointer.version);
  assert.deepEqual(manifest.generation, reader.snapshotMetadata.generation, "Run generation metadata differs");
  assert.deepEqual(manifest.data_classification, reader.snapshotMetadata.data_classification, "Run data classification differs");
  assert.deepEqual(Object.keys(manifest.tables).sort(), Object.keys(TABLES).sort(), "Run table set differs");
  for (const [name, table] of Object.entries(TABLES)) {
    const summary = manifest.tables[name];
    assert.deepEqual(summary.primary_key, table.primaryKey, `Primary key differs: ${name}`);
    assert.deepEqual(summary.columns, table.columns.map(columnMetadata), `Column contract differs: ${name}`);
    assert.equal(summary.row_count, declaration.tables[name].rowCount, `Row count differs: ${name}`);
    const prefix = table.layer === "silver" ? "silver" : "gold-reference";
    const key = `${prefix}/${pointer.version}/${name}/part.parquet`;
    assert.deepEqual(Object.keys(summary.files), [key], `Parquet paths differ: ${name}`);
    assert.equal(sha256(join(objects, key)), summary.files[key], `Parquet SHA-256 differs: ${name}`);
  }
  const files = readdirSync(objects, { recursive: true, withFileTypes: true }).flatMap(entry => {
    if (entry.isSymbolicLink()) throw new Error("Analytics bundles cannot contain symbolic links");
    if (!entry.isFile()) return [];
    const path = join(entry.parentPath, entry.name);
    const key = relative(objects, path).split(sep).join("/");
    return [{ key, path, sha256: sha256(path) }];
  }).sort((a, b) => a.key.localeCompare(b.key, "en"));
  const bundleSha256 = digest(Buffer.from(JSON.stringify({
    plan, files: files.map(file => [file.key, file.sha256]),
  })));
  return { root, objects, pointer, manifest, plan, files, reader, bundleSha256, verifiedManifestSha256: digest(delivery) };
}

export function validateVerified(value: unknown, expected: {
  version: string; accountId: string; bucket: string; workgroup: string; bundleSha256?: string; verifiedManifestSha256?: string;
  environment?: AnalyticsCloud["environment"]; region?: string;
}): asserts value is AnalyticsRunReport {
  if (!value || typeof value !== "object") throw new Error("Invalid archived Athena verification");
  const report = value as AnalyticsRunReport;
  for (const [key, required] of Object.entries(expected)) {
    if (required !== undefined && report[key as keyof AnalyticsRunReport] !== required) {
      throw new Error(`Archived Athena verification differs: ${key}`);
    }
  }
  if (report.format !== FORMAT || report.status !== "verified" || report.tables?.length !== 12 ||
      new Set(report.tables.map(table => table.name)).size !== 12 ||
      report.tables.some(table => !Object.hasOwn(TABLES, table.name)) || report.queries?.length !== 16 ||
      report.queries.some(query => query.state !== "SUCCEEDED" || !query.queryId) ||
      !/^[a-f0-9]{64}$/.test(report.verifiedManifestSha256)) {
    throw new Error("Incomplete archived Athena verification");
  }
  const pointer = parsePointer(Buffer.from(JSON.stringify(report.pointer)), "archived Athena verification");
  if (pointer.version !== report.version) throw new Error("Archived verification pointer differs from its version");
}

/** Uses an already provisioned private bucket and workgroup. Never replaces an existing database. */
export async function runAnalytics(cloud: AnalyticsCloud, options: AnalyticsRunOptions): Promise<AnalyticsRunReport> {
  const bundle = await inspectBundle(options.bundle, options.bucket, options.allowSynthetic === true && cloud.environment !== "real-aws");
  if (!/^[A-Za-z0-9._-]{1,128}$/.test(options.workgroup) || !/^\d{12}$/.test(options.accountId)) {
    throw new Error("Specify an AWS account ID and analytics workgroup");
  }
  const maxQuery = options.maxQueryScannedBytes ?? 100_000_000;
  const maxTotal = options.maxTotalScannedBytes ?? 1_600_000_000;
  const usdPerTb = options.usdPerTb ?? 5;
  if (!Number.isSafeInteger(maxQuery) || maxQuery <= 0 || !Number.isSafeInteger(maxTotal) || maxTotal < maxQuery ||
      !Number.isFinite(usdPerTb) || usdPerTb < 0) throw new Error("Invalid analytics scan or cost limits");
  if ((options.timeoutMs !== undefined && (!Number.isFinite(options.timeoutMs) || options.timeoutMs <= 0)) ||
      (options.pollMs !== undefined && (!Number.isFinite(options.pollMs) || options.pollMs < 0))) {
    throw new Error("Invalid analytics timeout or polling interval");
  }
  if (options.reportPath) {
    const path = relative(bundle.root, resolve(options.reportPath));
    if (!isAbsolute(path) && path !== ".." && !path.startsWith(".." + sep)) throw new Error("Write run reports outside the immutable bundle");
  }
  const { pointer, plan } = bundle;
  const report: AnalyticsRunReport = {
    format: FORMAT, attemptId: randomUUID(), version: pointer.version, environment: cloud.environment, region: cloud.region,
    accountId: options.accountId, bucket: options.bucket, workgroup: options.workgroup, database: plan.database, pointer,
    bundleSha256: bundle.bundleSha256, verifiedManifestSha256: bundle.verifiedManifestSha256,
    ...(bundle.manifest.inputFingerprint ? { inputFingerprint: bundle.manifest.inputFingerprint, input: bundle.manifest.input,
      tableCoverage: bundle.manifest.tableCoverage } : {}),
    startedAt: new Date().toISOString(), status: "running", previousVersion: null, previousETag: null,
    limits: { maxQueryScannedBytes: maxQuery, maxTotalScannedBytes: maxTotal, maxQueries: 16, usdPerTb },
    queries: [], tables: [], totalScannedBytes: 0, estimatedAthenaUsd: 0,
    costNote: "Athena-only estimate: MB rounding, 10 MB minimum/query, configured USD/TB; excludes S3, Glue, tax and transfer.",
  };
  function progress() {
    report.totalScannedBytes = report.queries.reduce((sum, query) => sum + (query.scannedBytes ?? 0), 0);
    report.estimatedAthenaUsd = report.queries.reduce((sum, query) => sum + (query.estimatedUsd ?? 0), 0);
    if (options.reportPath) {
      mkdirSync(dirname(resolve(options.reportPath)), { recursive: true });
      writeFileSync(options.reportPath, JSON.stringify(report, null, 2) + "\n");
    }
    options.onProgress?.(structuredClone(report));
  }
  let targetValidated = false;
  const verifiedKey = `runs/${pointer.version}/athena-verified.json`;
  progress();
  try {
    options.signal?.throwIfAborted();
    await cloud.checkTarget(maxQuery);
    targetValidated = true;
    const current = await cloud.store.current();
    const currentPointer = current ? parsePointer(current.bytes, POINTER_KEY) : null;
    report.previousETag = current?.etag ?? null;
    report.previousVersion = currentPointer?.version ?? null;
    if (options.expectedCurrentETag !== undefined && report.previousETag !== options.expectedCurrentETag) {
      throw new Error("Analytics pointer changed during input preparation");
    }
    const verifiedBytes = await optionalObject(cloud.store, verifiedKey);
    if (verifiedBytes) {
      const verified: unknown = JSON.parse(Buffer.from(verifiedBytes).toString("utf8"));
      validateVerified(verified, { version: report.version, accountId: report.accountId, bucket: report.bucket,
        workgroup: report.workgroup, bundleSha256: report.bundleSha256, verifiedManifestSha256: report.verifiedManifestSha256,
        environment: cloud.environment, region: cloud.region });
      assert.equal(digest(await cloud.store.getObject(pointer.manifestKey)), bundle.verifiedManifestSha256,
        "Archived delivery manifest differs from the Athena verification");
      await DeliverySnapshotAdapter.load(cloud.store, pointer.version);
      if (currentPointer?.version === pointer.version) {
        assert.deepEqual(currentPointer, pointer, "Active pointer differs from the verified bundle");
        report.status = "unchanged";
      } else {
        // Re-running an old input must not undo a later update or an intentional rollback.
        report.status = "verified_inactive";
      }
      report.tables = verified.tables;
      return report;
    }
    if (currentPointer?.version === pointer.version) throw new Error("Current version lacks an Athena verification; use a new version");
    if ((await cloud.store.list(`gold/${pointer.version}/`)).length) {
      throw new Error("Gold output already exists without verification; preserve it for diagnosis and use a new version");
    }
    // CreateDatabase is the reservation: AlreadyExists must fail, including incomplete runs.
    await cloud.createDatabase(plan.database, bundle.bundleSha256);
    for (const file of bundle.files) {
      if (file.key === POINTER_KEY) continue;
      options.signal?.throwIfAborted();
      const bytes = readFileSync(file.path);
      assert.equal(digest(bytes), file.sha256, `Bundle changed during upload: ${file.key}`);
      await cloud.store.putImmutable(file.key, bytes);
    }
    for (const table of plan.silver) await cloud.createTable(plan.database, table);
    const execute = async (label: string, sql: string) => {
      if (report.queries.length >= 16 || report.totalScannedBytes + maxQuery > maxTotal) {
        throw new Error("The next Athena query would exceed the run budget");
      }
      const index = report.queries.length;
      return executeQuery(cloud.athena, {
        label, sql, database: plan.database, workgroup: options.workgroup, output: plan.results, attemptId: report.attemptId,
        maxScannedBytes: maxQuery, usdPerTb, timeoutMs: options.timeoutMs, pollMs: options.pollMs, signal: options.signal,
        onChange(query) { report.queries[index] = query; progress(); },
      });
    };
    for (const gold of plan.gold) await execute(`ctas:${gold.name}`, gold.sql);
    for (const table of Object.values(TABLES)) {
      const query = await execute(`compare:${table.name}`, comparisonSql(table));
      const reference = await bundle.reader.readTable(table.name);
      assert.equal(reference.length, bundle.manifest.tables[table.name].row_count, `Reference row count differs: ${table.name}`);
      report.tables.push(await compareQueryResults(cloud.athena, query.queryId, table, reference, {
        acceptEmulatorBooleans: cloud.environment === "emulator",
        acceptEmulatorTemporalVarchar: cloud.environment === "emulator", signal: options.signal,
      }));
      progress();
    }
    report.status = "verified";
    report.finishedAt = new Date().toISOString();
    progress();
    await cloud.store.putImmutable(verifiedKey, Buffer.from(JSON.stringify(report) + "\n"));
    // All immutable objects were uploaded before CTAS. Do not re-upload every source CSV and receipt.
    for (const file of bundle.files) assert.equal(sha256(file.path), file.sha256, `Bundle changed during verification: ${file.key}`);
    options.signal?.throwIfAborted();
    await publishUploaded(cloud.store, pointer, bundle.verifiedManifestSha256, report.previousETag);
    report.status = "published";
    return report;
  } catch (error) {
    report.status = "failed";
    report.error = error instanceof Error ? error.message : "Analytics run failed";
    throw error;
  } finally {
    report.finishedAt = new Date().toISOString();
    progress();
    if (targetValidated) {
      try {
        await cloud.store.putImmutable(`runs/${pointer.version}/athena-attempts/${report.attemptId}.json`,
          Buffer.from(JSON.stringify(report) + "\n"));
      } catch (error) {
        // Local evidence survives a failed S3 write; never claim a fully recorded run.
        report.error = `${report.error ? report.error + "; " : ""}Could not archive the attempt record`;
        progress();
        if (report.status !== "failed") throw error;
      }
    }
  }
}

interface TemporaryCredentials { accessKeyId: string; secretAccessKey: string; sessionToken: string; expiration: Date }

export function readTemporaryCredentials(path: string): TemporaryCredentials {
  const info = statSync(path);
  if (!info.isFile() || (info.mode & 0o077) !== 0) throw new Error("Credentials must be a private file (mode 0600)");
  const value = readJson<Record<string, unknown>>(path);
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid temporary-credentials file");
  const raw = (value.Credentials ?? value) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) throw new Error("Invalid temporary-credentials file");
  const accessKeyId = raw.accessKeyId ?? raw.AccessKeyId;
  const secretAccessKey = raw.secretAccessKey ?? raw.SecretAccessKey;
  const sessionToken = raw.sessionToken ?? raw.SessionToken;
  const expires = raw.expiration ?? raw.Expiration;
  if (![accessKeyId, secretAccessKey, sessionToken, expires].every(item => typeof item === "string" && item.length > 0)) {
    throw new Error("Credentials require an access key, secret, session token, and expiration");
  }
  const expiration = new Date(expires as string);
  if (!Number.isFinite(expiration.getTime()) || expiration.getTime() <= Date.now()) throw new Error("Temporary credentials have expired");
  return { accessKeyId: accessKeyId as string, secretAccessKey: secretAccessKey as string,
    sessionToken: sessionToken as string, expiration };
}

export function realAwsCloud(options: { bucket: string; workgroup: string; accountId: string; signal?: AbortSignal; credentials: Omit<TemporaryCredentials, "expiration"> }): AnalyticsCloud {
  if (!/^\d{12}$/.test(options.accountId) || options.accountId === "000000000000") throw new Error("Specify the real AWS account ID");
  const base = {
    region: TOKYO, credentials: options.credentials, maxAttempts: 2, retryMode: "standard" as const,
    useFipsEndpoint: false, useDualstackEndpoint: false,
    requestHandler: { connectionTimeout: 10_000, requestTimeout: 15_000, throwOnRequestTimeout: true },
  };
  const s3 = new S3Client({ ...base, endpoint: `https://s3.${TOKYO}.amazonaws.com`, forcePathStyle: true, followRegionRedirects: false });
  const glue = new GlueClient({ ...base, endpoint: `https://glue.${TOKYO}.amazonaws.com` });
  const athena = new AthenaClient({ ...base, endpoint: `https://athena.${TOKYO}.amazonaws.com` });
  const sts = new STSClient({ ...base, endpoint: `https://sts.${TOKYO}.amazonaws.com` });
  const bucketOwner = { Bucket: options.bucket, ExpectedBucketOwner: options.accountId };
  const store = Object.assign(new AnalyticsStore(options.bucket, s3, options.accountId), {
    async current(): Promise<Current | null> {
      try {
        const response = await s3.send(new GetObjectCommand({ ...bucketOwner, Key: POINTER_KEY }));
        if (!response.Body || !response.ETag) throw new Error("Current pointer body or ETag is missing");
        return { bytes: await response.Body.transformToByteArray(), etag: response.ETag };
      } catch (error) { if (missing(error)) return null; throw error; }
    },
  });
  return {
    environment: "real-aws", region: TOKYO, store,
    async checkTarget(maxQueryScannedBytes) {
      const identity = await sts.send(new GetCallerIdentityCommand({}));
      if (identity.Account !== options.accountId) throw new Error("STS account differs from the requested AWS account");
      await s3.send(new HeadBucketCommand(bucketOwner));
      const location = await s3.send(new GetBucketLocationCommand(bucketOwner));
      if (location.LocationConstraint !== TOKYO) throw new Error("Analytics bucket must be in Tokyo");
      const block = (await s3.send(new GetPublicAccessBlockCommand(bucketOwner))).PublicAccessBlockConfiguration;
      if (!block?.BlockPublicAcls || !block.IgnorePublicAcls || !block.BlockPublicPolicy || !block.RestrictPublicBuckets) {
        throw new Error("Analytics bucket must have all four public access blocks enabled");
      }
      const group = (await athena.send(new GetWorkGroupCommand({ WorkGroup: options.workgroup }))).WorkGroup;
      const config = group?.Configuration;
      const cutoff = config?.BytesScannedCutoffPerQuery;
      if (!config || group?.State !== "ENABLED" || !cutoff || cutoff > maxQueryScannedBytes ||
          (config?.EngineVersion?.EffectiveEngineVersion ?? config?.EngineVersion?.SelectedEngineVersion) !== "Athena engine version 3") {
        throw new Error("Workgroup must be enabled on engine 3 with a scan cutoff within the requested limit");
      }
      // Enforced result locations conflict with CTAS external_location, which the plan pins per version.
      if (config.EnforceWorkGroupConfiguration || config.ManagedQueryResultsConfiguration?.Enabled) {
        throw new Error("Workgroup must allow the version-specific S3 output location for CTAS");
      }
    },
    async createDatabase(name, bundleSha256) {
      await glue.send(new CreateDatabaseCommand({ CatalogId: options.accountId,
        DatabaseInput: { Name: name, Parameters: { toyama_bundle_sha256: bundleSha256 } } }));
    },
    async createTable(database, table) {
      await glue.send(new CreateTableCommand({ CatalogId: options.accountId, DatabaseName: database, TableInput: table }));
    },
    athena: {
      async start(input) {
        const result = await athena.send(new StartQueryExecutionCommand({
          ClientRequestToken: input.token, QueryString: input.sql, WorkGroup: input.workgroup,
          QueryExecutionContext: { Database: input.database, Catalog: "AwsDataCatalog" },
          ResultConfiguration: { OutputLocation: input.output, ExpectedBucketOwner: options.accountId,
            EncryptionConfiguration: { EncryptionOption: "SSE_S3" } },
          ResultReuseConfiguration: { ResultReuseByAgeConfiguration: { Enabled: false } },
        }), { abortSignal: options.signal });
        if (!result.QueryExecutionId) throw new Error("Athena did not return a query ID");
        return result.QueryExecutionId;
      },
      async status(queryId) {
        const query = (await athena.send(new GetQueryExecutionCommand({ QueryExecutionId: queryId }), { abortSignal: options.signal })).QueryExecution;
        if (!query?.Status?.State) throw new Error("Athena did not return the query status");
        return { state: query.Status.State as QueryStatus["state"], reason: query.Status.StateChangeReason,
          scannedBytes: query.Statistics?.DataScannedInBytes };
      },
      async results(queryId, nextToken) {
        const page = await athena.send(new GetQueryResultsCommand({ QueryExecutionId: queryId, MaxResults: 1000, NextToken: nextToken }), { abortSignal: options.signal });
        return {
          columns: (page.ResultSet?.ResultSetMetadata?.ColumnInfo ?? []).map(column => ({ name: column.Name!, type: column.Type! })),
          rows: (page.ResultSet?.Rows ?? []).map(row => (row.Data ?? []).map(field => field.VarCharValue ?? null)),
          nextToken: page.NextToken,
        };
      },
      async stop(queryId) { await athena.send(new StopQueryExecutionCommand({ QueryExecutionId: queryId })); },
    },
  };
}

export async function activateVerified(cloud: AnalyticsCloud, options: {
  version: string; bucket: string; workgroup: string; accountId: string; expectedETag: string | null; maxQueryScannedBytes: number;
  reportPath?: string; maxTotalScannedBytes?: number; usdPerTb?: number; timeoutMs?: number; pollMs?: number; signal?: AbortSignal;
}) {
  assertVersion(options.version);
  if (!Number.isSafeInteger(options.maxQueryScannedBytes) || options.maxQueryScannedBytes <= 0) throw new Error("Invalid query scan limit");
  const maxTotal = options.maxTotalScannedBytes ?? 1_600_000_000;
  const usdPerTb = options.usdPerTb ?? 5;
  if (!Number.isSafeInteger(maxTotal) || maxTotal < options.maxQueryScannedBytes || !Number.isFinite(usdPerTb) || usdPerTb < 0) {
    throw new Error("Invalid analytics scan or cost limits");
  }
  await cloud.checkTarget(options.maxQueryScannedBytes);
  const record = {
    format: "toyama-pulse-analytics-activation-v1", attemptId: randomUUID(), version: options.version,
    accountId: options.accountId, bucket: options.bucket, workgroup: options.workgroup, environment: cloud.environment, region: cloud.region,
    startedAt: new Date().toISOString(), finishedAt: "", expectedETag: options.expectedETag,
    previousVersion: null as string | null, status: "requested", error: undefined as string | undefined,
    reverification: "skipped" as "skipped" | "running" | "passed" | "failed",
    limits: { maxQueryScannedBytes: options.maxQueryScannedBytes, maxTotalScannedBytes: maxTotal, maxQueries: 12, usdPerTb },
    queries: [] as QueryRecord[], tables: [] as Comparison[], totalScannedBytes: 0, estimatedAthenaUsd: 0,
  };
  try {
    const verified: unknown = JSON.parse(Buffer.from(await cloud.store.getObject(`runs/${options.version}/athena-verified.json`)).toString("utf8"));
    validateVerified(verified, { version: options.version, bucket: options.bucket, workgroup: options.workgroup, accountId: options.accountId,
      environment: cloud.environment, region: cloud.region });
    if (cloud.environment === "real-aws" && (verified.region !== TOKYO || !verified.inputFingerprint)) {
      throw new Error("Activation requires a verified real-data run in Tokyo");
    }
    const current = await cloud.store.current();
    record.previousVersion = current ? parsePointer(current.bytes, POINTER_KEY).version : null;
    if ((current?.etag ?? null) !== options.expectedETag) throw new Error("Current pointer ETag differs; inspect the latest version before activation");
    if (cloud.environment === "real-aws") {
      // Old Glue tables or Gold Parquet may be gone: compare the live tables again before moving the pointer.
      const database = `pulse_${options.version}`;
      if (verified.database !== database) throw new Error("Archived Athena verification database differs from the version");
      assert.equal(digest(await cloud.store.getObject(verified.pointer.manifestKey)), verified.verifiedManifestSha256,
        "Archived delivery manifest differs from the Athena verification");
      const reader = await DeliverySnapshotAdapter.load(cloud.store, options.version);
      const output = `s3://${options.bucket}/query-results/activation/${options.version}/${record.attemptId}/`;
      record.reverification = "running";
      try {
        for (const table of Object.values(TABLES)) {
          if (record.queries.length >= 12 || record.totalScannedBytes + options.maxQueryScannedBytes > maxTotal) {
            throw new Error("The next Athena query would exceed the activation budget");
          }
          const index = record.queries.length;
          const query = await executeQuery(cloud.athena, {
            label: `activate-compare:${table.name}`, sql: comparisonSql(table), database, workgroup: options.workgroup, output,
            attemptId: record.attemptId, maxScannedBytes: options.maxQueryScannedBytes, usdPerTb,
            timeoutMs: options.timeoutMs, pollMs: options.pollMs, signal: options.signal,
            onChange(change) {
              record.queries[index] = change;
              record.totalScannedBytes = record.queries.reduce((sum, item) => sum + (item.scannedBytes ?? 0), 0);
              record.estimatedAthenaUsd = record.queries.reduce((sum, item) => sum + (item.estimatedUsd ?? 0), 0);
            },
          });
          record.tables.push(await compareQueryResults(cloud.athena, query.queryId, table, await reader.readTable(table.name),
            { signal: options.signal }));
        }
        record.reverification = "passed";
      } catch (error) {
        record.reverification = "failed";
        throw error;
      }
    }
    // All data was uploaded before the queries. A failure between verification and publication
    // may have left only this pointer archive unwritten; its contents are bound by the verification.
    await cloud.store.putImmutable(`runs/${options.version}/pointer.json`,
      Buffer.from(JSON.stringify({ pointer: verified.pointer, verifiedManifestSha256: verified.verifiedManifestSha256 })));
    const archived = JSON.parse(Buffer.from(await cloud.store.getObject(`runs/${options.version}/pointer.json`)).toString("utf8"));
    if (archived.verifiedManifestSha256 !== verified.verifiedManifestSha256) throw new Error("Archived pointer differs from the Athena verification");
    options.signal?.throwIfAborted();
    await activateVersion(cloud.store, options.version, options.expectedETag);
    record.status = "activated";
    return record;
  } catch (error) {
    record.status = "failed";
    record.error = error instanceof Error ? error.message : "Analytics activation failed";
    throw error;
  } finally {
    record.finishedAt = new Date().toISOString();
    const bytes = Buffer.from(JSON.stringify(record, null, 2) + "\n");
    if (options.reportPath) {
      mkdirSync(dirname(resolve(options.reportPath)), { recursive: true });
      writeFileSync(options.reportPath, bytes);
    }
    try { await cloud.store.putImmutable(`runs/${options.version}/activation-attempts/${record.attemptId}.json`, bytes); }
    catch (error) { if (record.status !== "failed") throw error; }
  }
}

async function main() {
  const { values } = parseArgs({ options: {
    bundle: { type: "string" }, bucket: { type: "string" }, workgroup: { type: "string" }, "account-id": { type: "string" },
    "credentials-file": { type: "string" }, "real-aws": { type: "boolean" }, report: { type: "string" },
    "max-query-scan-bytes": { type: "string" }, "max-total-scan-bytes": { type: "string" }, "usd-per-tb": { type: "string" },
    "timeout-seconds": { type: "string" }, "activate-version": { type: "string" }, "expected-etag": { type: "string" },
    "if-absent": { type: "boolean" },
  } });
  const { bucket, workgroup, "account-id": accountId, "credentials-file": credentialsFile, bundle } = values;
  if (!values["real-aws"] || !bucket || !workgroup || !accountId || !credentialsFile ||
      Boolean(bundle) === Boolean(values["activate-version"])) {
    throw new Error("Specify --real-aws --bucket --workgroup --account-id --credentials-file and exactly one of --bundle or --activate-version");
  }
  // This dedicated process never discovers ambient AWS credentials, profiles, or endpoint overrides.
  for (const key of Object.keys(process.env)) if (key.startsWith("AWS_") || key.startsWith("CDK_")) delete process.env[key];
  const credentials = readTemporaryCredentials(credentialsFile);
  const cloud = realAwsCloud({ bucket, workgroup, accountId, credentials });
  const maxQuery = Number(values["max-query-scan-bytes"] ?? 100_000_000);
  if (!Number.isSafeInteger(maxQuery) || maxQuery <= 0) throw new Error("Invalid --max-query-scan-bytes");
  const reportPath = values.report ?? resolve(".artifacts/analytics-runs", `${randomUUID()}.json`);
  const controller = new AbortController();
  const interrupt = () => controller.abort(new Error("Analytics run interrupted"));
  process.once("SIGINT", interrupt);
  process.once("SIGTERM", interrupt);
  try {
    const limits = {
      maxQueryScannedBytes: maxQuery, maxTotalScannedBytes: Number(values["max-total-scan-bytes"] ?? 1_600_000_000),
      usdPerTb: Number(values["usd-per-tb"] ?? 5), timeoutMs: Number(values["timeout-seconds"] ?? 120) * 1000,
      signal: controller.signal, reportPath,
    };
    if (values["activate-version"]) {
      if (Boolean(values["expected-etag"]) === Boolean(values["if-absent"])) {
        throw new Error("Activation requires exactly one of --expected-etag or --if-absent");
      }
      const activation = await activateVerified(cloud, {
        version: values["activate-version"], bucket, workgroup, accountId, expectedETag: values["expected-etag"] ?? null, ...limits,
      });
      console.log(JSON.stringify({ status: activation.status, version: activation.version, tables: activation.tables.length,
        scannedBytes: activation.totalScannedBytes, estimatedAthenaUsd: activation.estimatedAthenaUsd, reportPath }));
      return;
    }
    const report = await runAnalytics(cloud, { bundle: bundle!, bucket, workgroup, accountId, ...limits });
    console.log(JSON.stringify({ status: report.status, version: report.version, database: report.database,
      tables: report.tables.length, scannedBytes: report.totalScannedBytes, estimatedAthenaUsd: report.estimatedAthenaUsd, reportPath }));
    if (report.status === "verified_inactive") process.exitCode = 2;
  } finally {
    process.removeListener("SIGINT", interrupt);
    process.removeListener("SIGTERM", interrupt);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  main().catch(error => { console.error(error instanceof Error ? error.message : "Analytics run failed"); process.exitCode = 1; });
}
