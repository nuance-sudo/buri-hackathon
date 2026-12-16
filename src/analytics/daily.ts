import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DeliverySnapshotAdapter, parsePointer, POINTER_KEY } from "../adapters/delivery-repository.js";
import { writeJson } from "../adapters/files.js";
import { digest, timestampJst } from "../passages/receipts.js";
import { buildAnalyticsInput } from "./build.js";
import { checkDailyCoverage, dailyRange, extractLedger } from "./daily-input.js";
import { loadRealInput } from "./real-input.js";
import type { RealInputConfig } from "./real-input.js";
import { realAwsCloud, runAnalytics, validateVerified } from "./run.js";
import type { AnalyticsCloud } from "./run.js";

const SHA = /^[0-9a-f]{64}$/;
const TOKYO = "ap-northeast-1";
type Target = { bucket: string; workgroup: string; accountId: string; inputSha: string };
type Ledger = { bytes: Uint8Array; etag: string; versionId: string; modified: Date };
type DailySources = Pick<RealInputConfig, "locations" | "calendar" | "weather" | "transit" | "events">;

export function scheduledDay(now: Date, scheduledAt?: string) {
  if (scheduledAt !== undefined) {
    const age = now.getTime() - Date.parse(scheduledAt);
    assert(age >= 0 && age <= 30 * 60_000 && dailyRange(new Date(scheduledAt)).to === dailyRange(now).to,
      "Expired or invalid schedule event");
  }
  return dailyRange(now);
}

// The deployment pins the manifest hash. Every source also has its own Bronze content hash.
// Only the five source declarations are carried forward, never local paths or a previous cutoff.
export async function prepareSources(directory: string, inputSha: string, get: (key: string) => Promise<Uint8Array>) {
  assert(SHA.test(inputSha), "Invalid daily manifest key");
  const bytes = await get(`daily-input/${inputSha}.json`);
  assert.equal(digest(bytes), inputSha, "Daily manifest hash mismatch");
  const { locations, calendar, weather, transit, events } = JSON.parse(Buffer.from(bytes).toString()) as DailySources;
  assert(events && weather?.length && transit?.length, "Incomplete daily source manifest");
  for (const source of [locations, calendar, events, ...weather.map(w => w.file), ...transit.map(t => t.file)]) {
    const match = /^[a-zA-Z0-9_-]+\.(json|csv|zip)$/.exec(source.path);
    assert(match && SHA.test(source.sha256), "Invalid daily source reference");
    const original = await get(`bronze/originals/${source.sha256}.${match[1]}`);
    assert.equal(digest(original), source.sha256, "Daily source hash mismatch");
    writeFileSync(join(directory, source.path), original, { flag: "wx" });
  }
  return { locations, calendar, weather, transit, events };
}

export async function runDaily(cloud: AnalyticsCloud, target: Target, ledger: Ledger,
  now: Date, requestId: string, signal: AbortSignal, scheduledAt?: string,
  phase: (name: string) => void = () => {}) {
  phase("schedule");
  const range = scheduledDay(now, scheduledAt);
  assert(cloud.environment === "real-aws" && cloud.region === TOKYO, "Expected real Tokyo analytics");
  assert(ledger.versionId && ledger.etag && ledger.modified <= now, "Invalid ledger snapshot");
  assert(/^[a-f0-9-]{32,36}$/i.test(requestId), "Missing invocation ID");
  const { bucket, workgroup, accountId, inputSha } = target;
  phase("active-version");
  const current = await cloud.store.current();
  assert(current, "Seed and verify the initial version before scheduling");
  const pointer = parsePointer(current.bytes, POINTER_KEY);
  const get = (key: string) => cloud.store.getObject(key);
  const verified: unknown = JSON.parse(Buffer.from(await get(`runs/${pointer.version}/athena-verified.json`)).toString());
  validateVerified(verified, { version: pointer.version, bucket, workgroup, accountId, region: TOKYO, environment: "real-aws" });
  assert.deepEqual(verified.pointer, pointer);
  const previous = verified.input as ReturnType<typeof loadRealInput>["report"];
  assert(previous.mode === "real" && previous.range.to <= range.to && verified.inputFingerprint === previous.inputFingerprint,
    "Refusing to replace a newer or inconsistent snapshot");
  // S3 LastModified is second-granular. The immutable ZIP bounds what was available.
  const asOfJst = timestampJst(new Date(ledger.modified.getTime() + 999).toISOString());
  assert(asOfJst >= previous.asOfJst, "Ledger is older than the active acquisition cutoff");

  const directory = mkdtempSync(join(tmpdir(), "daily-analytics-"));
  try {
    phase("source-hashes");
    const sources = await prepareSources(directory, inputSha, get);
    phase("extract-ledger");
    extractLedger(ledger.bytes, join(directory, "ledger"));
    const config = join(directory, "input.json");
    writeJson(config, {
      format: "toyama-analytics-input-v1", mode: "real", passagesRoot: "ledger", range,
      cameraIds: Array.from({ length: 27 }, (_, i) => String(i + 1).padStart(2, "0")),
      asOfJst, recordedAtJst: timestampJst(now.toISOString()), ...sources,
      ledgerSnapshot: { sha256: digest(ledger.bytes), versionId: ledger.versionId, etag: ledger.etag },
    });
    phase("normalize");
    const input = loadRealInput(config);
    phase("coverage");
    checkDailyCoverage(input.report, previous);
    const summary = { through: range.to, from: range.from, inputFingerprint: input.report.inputFingerprint,
      rows: input.report.rowCounts.fact_pedestrian_hourly, gapCount: input.report.gaps.length };
    if (verified.inputFingerprint === summary.inputFingerprint) {
      phase("verify-replay");
      assert.equal(digest(await get(pointer.manifestKey)), verified.verifiedManifestSha256);
      await DeliverySnapshotAdapter.load(cloud.store, pointer.version);
      assert.equal((await cloud.store.current())?.etag, current.etag, "Pointer changed during replay");
      return { ...summary, version: pointer.version, status: "unchanged", queries: 0, scannedBytes: 0 };
    }
    // A failed CTAS may leave a partial prefix. Each new attempt needs its own database.
    const version = `daily_${range.to.replaceAll("-", "")}_${requestId.replaceAll("-", "").toLowerCase().slice(0, 16)}`;
    const bundle = join(directory, "bundle");
    signal.throwIfAborted();
    phase("build");
    await buildAnalyticsInput(bundle, version, timestampJst(now.toISOString()), bucket, input);
    phase("athena-and-publish");
    const report = await runAnalytics(cloud, { bucket, workgroup, accountId, bundle, signal, expectedCurrentETag: current.etag });
    assert.equal(report.status, "published");
    return { ...summary, version, status: report.status, queries: report.queries.length,
      scannedBytes: report.totalScannedBytes, estimatedAthenaUsd: report.estimatedAthenaUsd };
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

type Context = { awsRequestId: string; invokedFunctionArn: string; getRemainingTimeInMillis(): number };

export async function handler(event: { scheduledAt?: string }, context: Context) {
  const { FORECAST_BUCKET: forecast, ANALYTICS_BUCKET: bucket, ANALYTICS_ACCOUNT_ID: accountId,
    INPUT_SHA256: inputSha, WORKGROUP: workgroup, AWS_REGION, AWS_ACCESS_KEY_ID: accessKeyId,
    AWS_SECRET_ACCESS_KEY: secretAccessKey, AWS_SESSION_TOKEN: sessionToken } = process.env;
  assert(forecast && bucket && forecast !== bucket && inputSha && SHA.test(inputSha) &&
    workgroup === "toyama-pulse-analytics" && accountId && AWS_REGION === TOKYO &&
    context.invokedFunctionArn.startsWith(`arn:aws:lambda:${TOKYO}:${accountId}:function:`) &&
    accessKeyId && secretAccessKey && sessionToken, "Invalid daily Lambda configuration");
  const credentials = { accessKeyId, secretAccessKey, sessionToken };
  const signal = AbortSignal.timeout(Math.max(1, context.getRemainingTimeInMillis() - 45_000));
  const target = { bucket, accountId, inputSha, workgroup };
  const cloud = realAwsCloud({ ...target, credentials, signal });
  const s3 = new S3Client({ region: TOKYO, credentials, maxAttempts: 2 });
  let phase = "fetch-ledger";
  try {
    const object = await s3.send(new GetObjectCommand({ Bucket: forecast, ExpectedBucketOwner: accountId,
      Key: "forecast/state.zip" }), { abortSignal: signal });
    assert(object.Body && object.LastModified && object.ETag && object.VersionId &&
      object.ContentLength && object.ContentLength <= 64 * 1024 * 1024, "Missing or oversized forecast ledger");
    const result = await runDaily(cloud, target, { bytes: await object.Body.transformToByteArray(),
      etag: object.ETag, versionId: object.VersionId, modified: object.LastModified },
    new Date(), context.awsRequestId, signal, event.scheduledAt, name => { phase = name; });
    console.log(JSON.stringify(result));
    return result;
  } catch (error) {
    // Details of Athena failures are in the private attempt report. Do not log source values.
    const reason = phase === "coverage" && error instanceof Error &&
      /^(Incomplete acquisition:|No camera has data|Lost observation:)/.test(error.message) ? error.message : undefined;
    console.error({ requestId: context.awsRequestId, phase, reason, name: error instanceof Error ? error.name : "Unknown" });
    throw new Error("Daily analytics failed");
  } finally {
    s3.destroy();
  }
}
