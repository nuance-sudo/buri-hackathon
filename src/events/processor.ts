import { readFileSync } from "node:fs";
import { join } from "node:path";
import { applyJudgments, type Judgment } from "./matching.js";
import { digest, expand, projectRows } from "./projects.js";
import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { collect, type Feed, type Receipt } from "./intake.js";
import { receipt } from "./receipt.js";

const s3 = new S3Client({});
const prefixes = ["events/raw/grok-x/", "events/raw/grok-web/"];
const keyPattern = /^events\/raw\/(grok-x|grok-web)\/((?!test-)[a-zA-Z0-9_-]{1,80})\/[a-f0-9]{64}\.json$/;

// Receipts arrive newest first. An explicit correction supersedes only earlier
// reports of the same performance. Never infer a cancellation from an omission.
function reconcile(files: ReturnType<typeof expand>) {
  const withdrawn = new Map<string, Set<number | undefined>>();
  const key = (name: string, date: string, venue: string) =>
    JSON.stringify([name.normalize("NFKC"), date, venue.normalize("NFKC")]);
  let removed = 0;
  const active = files.map(file => {
    if (file.status === "failed") return file;
    const items = file.items.filter(item => {
      const cancelled=[item.venue,item.parentVenue].some(venue=>{
        if (!venue) return false;
        const slots=withdrawn.get(key(item.name,item.date,venue));
        return slots?.has(undefined) || (item.start_at && slots?.has(Date.parse(item.start_at)));
      });
      if (!cancelled) return true;
      removed++;
      return false;
    });
    for (const item of file.items) {
      const moved = item.event_status === "changed" && (item.previous_date || item.previous_venue);
      if (!moved && item.event_status !== "cancelled" && item.event_status !== "postponed") continue;
      const id = key(item.name, item.previous_date ?? item.date, item.previous_venue ?? item.venue);
      const slots = withdrawn.get(id) ?? new Set<number | undefined>();
      slots.add(!moved && item.start_at ? Date.parse(item.start_at) : undefined);
      withdrawn.set(id, slots);
    }
    return {...file, items};
  });
  return { active, removed };
}

// The deployment package carries only input fingerprints and classifications.
// A changed source, date, model or question invalidates its fingerprint.
function bundledJudgments():Judgment[] {
  const root=process.env.LAMBDA_TASK_ROOT;
  if (!root) return [];
  try {
    const entries:unknown=JSON.parse(readFileSync(join(root,"event-decisions.json"),"utf8"));
    if (!Array.isArray(entries) || entries.some(e=>!e || typeof e.key!=="string" ||
        !/^[a-f0-9]{64}$/.test(e.key) || typeof e.result!=="string")) return [];
    return entries;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code!=="ENOENT") console.warn("Invalid event decisions");
    return [];
  }
}

export function mapData(files: Receipt[], judgments:Judgment[] = []) {
  const { active, removed } = reconcile(expand(files));
  const { rows, totals } = collect(active);
  // Allow-list the map fields. Never copy raw receipts, observations or past editions.
  const original = projectRows(rows);
  const areas = judgments.length ? applyJudgments(original,judgments) : original;
  // Keep source timestamps and rule URLs out of the public v1 feed.
  const hours = areas.flatMap(({occurrenceId,item,hourRules}) => {
    if (!hourRules?.length) return [];
    const unique = new Map(hourRules.map(rule => [digest(rule),rule]));
    const period = {startDate:item.date, endDate:item.end_date ?? item.date};
    // IDs are local to a receipt. Namespace collisions without picking a winner.
    const ids = new Set<string>();
    const rules = [...unique].sort(([a],[b]) => a.localeCompare(b)).map(([hash,rule]) => {
      const id = ids.has(rule.id) ? hash + ":" + rule.id : rule.id;
      ids.add(id);
      return {...rule,id};
    });
    return [{occurrenceId,period,hourRules:rules}];
  });
  const publicRows = areas.map(({hourRules, ...row}) => row);
  return { totals, removed, hours, data: {version: 1, rows: publicRows} satisfies Feed };
}

type Notification = { Records?: {s3: {bucket: {name: string}; object: {key: string}}}[] };

// Read the current ETag before listing inputs. A concurrent writer invalidates
// this rebuild. Retry from fresh listings, never reuse a stale body.
export async function handler(event: Notification) {
  const Bucket = process.env.EVENT_BUCKET;
  if (!Bucket || !event.Records?.some(({s3}) => s3.bucket.name === Bucket &&
      keyPattern.test(decodeURIComponent(s3.object.key)))) return;
  const OutputBucket = process.env.EVENT_OUTPUT_BUCKET;
  if (!OutputBucket) throw Error("EVENT_OUTPUT_BUCKET is required");
  if (OutputBucket === Bucket) throw Error("EVENT_OUTPUT_BUCKET must differ from EVENT_BUCKET");
  for (let attempt = 0; ; attempt++) {
    try {
      return await rebuild(Bucket, OutputBucket);
    } catch (error) {
      const status = (error as { $metadata?: { httpStatusCode?: number } })?.$metadata?.httpStatusCode;
      if (attempt >= 2 || (status !== 409 && status !== 412)) throw error;
    }
  }
}

async function rebuild(Bucket: string, OutputBucket: string) {
  const Key = "events/derived/map-events.json";
  const current = await s3.send(new ListObjectsV2Command({Bucket: OutputBucket, Prefix: Key, MaxKeys: 1}));
  const etag = current.Contents?.find(object => object.Key === Key)?.ETag;
  const files: Receipt[] = [];
  for (const Prefix of prefixes) {
    let token: string | undefined;
    do {
      const page = await s3.send(new ListObjectsV2Command({Bucket, Prefix, ContinuationToken: token}));
      for (const {Key} of page.Contents ?? []) {
        if (!Key) continue;
        const match = keyPattern.exec(Key);
        if (!match) continue;
        const {Body} = await s3.send(new GetObjectCommand({Bucket, Key}));
        if (!Body) throw Error("Missing receipt");
        const file = receipt.parse(JSON.parse(await Body.transformToString()));
        if (file.discovered_by !== match[1] || file.run_id !== match[2])
          throw Error("Incompatible receipt");
        files.push(file);
      }
      token = page.NextContinuationToken;
    } while (token);
  }
  files.sort((a,b) => (b.fetched_at ?? "").localeCompare(a.fetched_at ?? ""));
  const {totals, removed, data} = mapData(files,bundledJudgments());
  if (!data.rows.length && !removed) return;
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 4_000_000) throw Error("Event map exceeds preview budget");
  await s3.send(new PutObjectCommand({
    Bucket: OutputBucket, Key, Body: body, ...(etag ? {IfMatch: etag} : {IfNoneMatch: "*"}),
    ContentType: "application/json", CacheControl: "no-store",
  }));
  console.log({...totals, mapped: data.rows.length});
}
