import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { collect, type Feed, type Receipt } from "./intake.js";

const s3 = new S3Client({});
const prefixes = ["events/raw/grok-x/", "events/raw/grok-web/"];
const keyPattern = /^events\/raw\/(grok-x|grok-web)\/((?!test-)[a-zA-Z0-9_-]{1,80})\/[a-f0-9]{64}\.json$/;

export function mapData(files: Receipt[]) {
  const { rows, totals } = collect(files);
  // Allow-list the map fields. Never copy raw receipts, observations or past editions.
  const areas = rows.filter(r => r.rings.length).map(({item, rings, labels, sources}) => {
    const {name, venue, date, end_date, start_at, end_at, category} = item;
    return {
      item: {name, venue, date, end_date, start_at, end_at, category,
        conditions: {admission: item.conditions?.admission}},
      rings, labels, sources: [...sources].sort(),
    };
  });
  return { totals, data: {version: 1, rows: areas} satisfies Feed };
}

type Notification = { Records?: {s3: {bucket: {name: string}; object: {key: string}}}[] };

// One writer, full rebuild for the small pilot. Replays and late notifications
// see the same immutable receipts. Publish a single object only after all reads.
export async function handler(event: Notification) {
  const Bucket = process.env.EVENT_BUCKET;
  if (!Bucket || !event.Records?.some(({s3}) => s3.bucket.name === Bucket &&
      keyPattern.test(decodeURIComponent(s3.object.key)))) return;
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
        const file = JSON.parse(await Body.transformToString()) as Receipt;
        if (file.version !== 2 || file.discovered_by !== match[1] || file.run_id !== match[2])
          throw Error("Incompatible receipt");
        files.push(file);
      }
      token = page.NextContinuationToken;
    } while (token);
  }
  files.sort((a,b) => (b.fetched_at ?? "").localeCompare(a.fetched_at ?? ""));
  const {totals, data} = mapData(files);
  if (!data.rows.length) return;
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 4_000_000) throw Error("Event map exceeds preview budget");
  await s3.send(new PutObjectCommand({
    Bucket, Key: "events/derived/map-events.json", Body: body,
    ContentType: "application/json", CacheControl: "no-store",
  }));
  console.log({...totals, mapped: data.rows.length});
}
