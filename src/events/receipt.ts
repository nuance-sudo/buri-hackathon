import { hourRules, withinPeriod } from "./hour-rules.js";
import { MAX_EVENT_CANDIDATES } from "./limits.js";
import { z } from "zod";

const label = z.string().trim().min(1).max(160);
const control = /[\p{Cc}\u2028\u2029]/u;
const urlLike = /(?:[a-z][a-z0-9+.-]*:\/\/|\b(?:https?|mailto|javascript|data|file|tel):|\bwww\.|(?:^|\s)\/\/[a-z0-9-]+(?:\.[a-z0-9-]+)+|(?:^|[^a-z0-9])(?:[a-z0-9-]+\.)+(?:(?:com|net|org|jp|co|io|me|tv|gg|ly|be|gl|info|biz|edu|gov|app|dev|site|shop|store|xyz)(?=$|[^a-z0-9])|[a-z]{2,}\/))/i;
const keyword = z.string()
  .refine(value => !control.test(value))
  .overwrite(value => value.normalize("NFKC").trim())
  .min(1)
  .max(24)
  .refine(value => !control.test(value) && !value.includes("@") && !urlLike.test(value));
const instant = z.iso.datetime({ offset: true }).nullish().transform(value => value ?? undefined);
const jstDay = (time: string) => new Date(Date.parse(time) + 9 * 3600_000).toISOString().slice(0, 10);
const point = z.object({ longitude: z.number(), latitude: z.number() }).nullish();
const place = z.object({ name: label, venue_reference: point, reported_point: point });
const source = z.url({ protocol: /^https?$/ }).max(1500).refine(value => {
  if (!/^https?:\/\//i.test(value)) return false;
  const url = new URL(value);
  return url.hostname.includes(".") && !url.username && !url.password;
});

// Validate the fields read by collect before aggregation. mapData limits the output again.
const event = place.extend({
  venue: label,
  previous_date: z.iso.date().optional(),
  previous_venue: label.optional(),
  date: z.iso.date(),
  end_date: z.iso.date().optional(),
  start_at: instant,
  end_at: instant,
  category: label.optional(),
  hourRules,
  keywords: z.array(keyword).max(8).optional(),
  conditions: z.object({ admission: z.enum(["free", "paid", "mixed"]).optional() }).optional(),
  event_status: z.enum(["scheduled", "changed", "cancelled", "postponed"]),
  source_url: source,
  programme:z.array(z.object({kind:label,venue:label.optional(),
    start_at:z.iso.datetime({offset:true}),end_at:instant})).max(40).optional(),
  venues: z.array(place.extend({source_url:source.optional()})).max(20).optional(),
}).refine(withinPeriod, "時刻ルールの適用日と会期を確認してください")
  .refine(item => !item.end_date || item.end_date >= item.date)
  .refine(item => !item.start_at || jstDay(item.start_at) === item.date)
  .refine(item => !item.end_at || (item.end_date ? jstDay(item.end_at) === item.end_date : jstDay(item.end_at) >= item.date))
  .refine(item => !item.start_at || !item.end_at || Date.parse(item.end_at) > Date.parse(item.start_at));

export const receipt = z.object({
  version: z.literal(2),
  run_id: z.string().regex(/^(?!test-)[a-zA-Z0-9_-]{1,80}$/),
  discovered_by: z.enum(["grok-x", "grok-web"]),
  status: z.enum(["success", "partial", "failed"]),
  fetched_at: z.iso.datetime({ offset: true }).optional(),
  items: z.array(event).max(MAX_EVENT_CANDIDATES),
}).refine(file => file.status !== "failed" || !file.items.length);
