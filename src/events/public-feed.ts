import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { z } from "zod";
import { mapData } from "./processor.js";

const label = z.string().trim().min(1).max(160);
const instant = z.iso.datetime({ offset: true }).nullish().transform(value => value ?? undefined);
const jstDay = (time: string) => new Date(Date.parse(time) + 9 * 3600_000).toISOString().slice(0, 10);
const point = z.object({ longitude: z.number(), latitude: z.number() }).nullish();
const place = z.object({ name: label, venue_reference: point, reported_point: point });
const source = z.url({ protocol: /^https?$/ }).max(1500).refine(value => {
  if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
  const url = new URL(value);
  return url.hostname.includes(".") && !url.username && !url.password;
});

// Validate the fields read by collect before aggregation. mapData limits the output again.
const event = place.extend({
  venue: label,
  date: z.iso.date(),
  end_date: z.iso.date().optional(),
  start_at: instant,
  end_at: instant,
  category: label.optional(),
  conditions: z.object({ admission: z.enum(["free", "paid", "mixed"]).optional() }).optional(),
  event_status: z.enum(["scheduled", "changed", "cancelled", "postponed"]),
  source_url: source,
  venues: z.array(place).max(20).optional(),
}).refine(item => !item.end_date || item.end_date >= item.date)
  .refine(item => !item.start_at || jstDay(item.start_at) === item.date)
  .refine(item => !item.end_at || (item.end_date ? jstDay(item.end_at) === item.end_date : jstDay(item.end_at) >= item.date))
  .refine(item => !item.start_at || !item.end_at || Date.parse(item.end_at) > Date.parse(item.start_at));

const receipt = z.object({
  version: z.literal(2),
  run_id: z.string().regex(/^(?!test-)[a-zA-Z0-9_-]{1,80}$/),
  discovered_by: z.enum(["grok-x", "grok-web"]),
  status: z.enum(["success", "partial", "failed"]),
  fetched_at: z.iso.datetime({ offset: true }).optional(),
  items: z.array(event).max(50),
}).refine(file => file.status !== "failed" || !file.items.length);

export function toPublicFeed(inputs: unknown[]) {
  const files = inputs.map(input => receipt.parse(input));
  files.sort((a, b) => (b.fetched_at ?? "").localeCompare(a.fetched_at ?? ""));
  const { data } = mapData(files);
  if (!data.rows.length) throw Error("No events with map areas");
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 4_000_000) throw Error("Event map exceeds 4 MB");
  return body;
}

async function publish(paths: string[]) {
  if (!paths.length) throw Error("Specify local event receipt files");
  const inputs = await Promise.all(paths.map(async path => JSON.parse(await readFile(path, "utf8"))));
  const body = toPublicFeed(inputs);
  const output = "apps/web/dist/assets/map-events.json";
  const temporary = output + "." + process.pid + ".tmp";
  await writeFile(temporary, body, { flag: "wx" });
  await rename(temporary, output);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  publish(process.argv.slice(2)).catch(() => {
    console.error("イベントの書き出しに失敗しました。受付 JSON とビルド先を確認してください。");
    process.exitCode = 1;
  });
}
