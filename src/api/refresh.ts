import { readFileSync } from "node:fs";
import { GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { unzipSync } from "fflate";
import { buildDailyArchive, mergeForecast } from "./daily-archive.js";
import { digest } from "./toyama-archive.js";

const s3 = new S3Client({});

function forecast(bytes: Uint8Array) {
  const files = unzipSync(bytes, { filter: file => file.name === "forecast.json" });
  return JSON.parse(Buffer.from(files["forecast.json"]).toString("utf8"));
}

// Seed the versioned object before enabling the schedule. A missing object or
// concurrent refresh must never turn into an unconditional write.
export async function refresh(client: Pick<S3Client, "send">, now: Date) {
  const { DAILY_BUCKET, DAILY_KEY, SNAPSHOT_BUCKET, TOYAMA_SHA256 } = process.env;
  if (!DAILY_BUCKET || !SNAPSHOT_BUCKET || DAILY_BUCKET === SNAPSHOT_BUCKET ||
      DAILY_KEY !== "daily/preview.zip" || !TOYAMA_SHA256 || !/^[0-9a-f]{64}$/.test(TOYAMA_SHA256)) {
    throw new Error("Invalid daily configuration");
  }
  const get = async (Bucket: string, Key: string) => {
    const object = await client.send(new GetObjectCommand({ Bucket, Key }));
    if (!object.Body || !object.ETag) throw new Error("Missing input");
    return { bytes: await object.Body.transformToByteArray(), etag: object.ETag, sha: object.Metadata?.sha256 };
  };
  const current = await get(SNAPSHOT_BUCKET, DAILY_KEY);
  if (digest(current.bytes) !== current.sha) throw new Error("Current preview hash mismatch");
  const base = await get(SNAPSHOT_BUCKET, `snapshots/toyama-${TOYAMA_SHA256.slice(0, 16)}/preview.zip`);
  const ledger = await get(DAILY_BUCKET, "forecast/state.zip");
  const next = await buildDailyArchive(base.bytes, TOYAMA_SHA256, ledger.bytes, now, {current: current.bytes, seed: readFileSync("toyama-2026.zip")});
  mergeForecast(forecast(current.bytes), forecast(next.bytes), next.end);
  if (next.hash !== current.sha) {
    await client.send(new PutObjectCommand({
      Bucket: SNAPSHOT_BUCKET, Key: DAILY_KEY, IfMatch: current.etag,
      Body: next.bytes, ContentType: "application/zip", Metadata: { sha256: next.hash },
      ChecksumSHA256: Buffer.from(next.hash, "hex").toString("base64"),
    }));
  }
  return { through: next.end, weatherThrough: next.weatherThrough, version: "toyama-" + next.hash.slice(0, 16), changed: next.hash !== current.sha };
}

export async function handler() {
  try {
    const result = await refresh(s3, new Date());
    console.log(result);
    return result;
  } catch (error) {
    console.error({ name: error instanceof Error ? error.name : "Unknown" });
    throw new Error("Daily preview was not published");
  }
}
