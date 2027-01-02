import { z } from "zod";

export const label = z.string().trim().min(1).max(160);
export const url = z.url({ protocol: /^https?$/ }).max(1500).refine(value => {
  if (!URL.canParse(value)) return false;
  const u = new URL(value);
  return !u.username && !u.password && u.hostname.includes(".");
});
export const instant = z.iso.datetime({ offset: true });
export function jstDate(ms: number) {
  return new Date(ms + 9 * 3600000).toISOString().slice(0, 10);
}
const provenance = {
  source_url: url,
  source_kind: z.enum(["organizer", "venue", "ticketing", "government", "media", "public_post", "other"]),
  published_at: instant.nullable().describe("公表時刻不明ならnull"),
  observed_at: instant.describe("情報を実際に確認した時刻"),
};
const provenanceOrderMessage = "公表、観測、受付の順序を確認してください";
const validProvenance = (p: { published_at: string | null; observed_at: string }) =>
  Date.parse(p.observed_at) <= Date.now() &&
  (!p.published_at || Date.parse(p.published_at) <= Date.parse(p.observed_at));
const evidence = z.strictObject(provenance).refine(validProvenance, provenanceOrderMessage);

const quantity = z.enum(["expected_attendance","actual_attendance","capacity","registrations",
  "waitlist","booths","exhibitors","likes","reposts","views"]);
export const observation = z.strictObject({
  ...provenance, metric: quantity,
  value: z.int().nonnegative(),
  scope: z.enum(["edition","day","session","venue","post","unknown"]),
  basis: z.enum(["unique","cumulative","unspecified"]).optional(),
  day: z.iso.date().optional(), session: label.optional(), venue: label.optional(),
}).superRefine((o, ctx) => {
  const invalid = (message: string) => ctx.addIssue({code:"custom", message});
  if (!validProvenance(o))
    invalid(provenanceOrderMessage);
  if (["likes","reposts","views"].includes(o.metric) !== (o.scope === "post"))
    invalid("投稿指標はpostに限定してください");
  if (o.scope === "day" && !o.day || o.scope === "session" && !o.session || o.scope === "venue" && !o.venue)
    invalid("集計対象の日付、枠名、会場を指定してください");
  if (o.metric === "actual_attendance" && o.day && o.day > jstDate(Date.parse(o.observed_at)))
    invalid("未来日の動員実績は登録できません");
});

export const programme = z.strictObject({
  name: label,
  kind: z.enum(["doors","registration","last_entry","exit","main","break","social","sales","other"])
    .describe("last_entry=告知に明記された最終入場, exit=告知に明記された退場開始"),
  venue: label.optional(), start_at: instant, end_at: instant.nullish(),
  evidence: evidence.optional().describe("最終入場と退場開始には会場名と出典が必須"),
}).refine(p => !["last_entry","exit"].includes(p.kind) || !!(p.venue && p.evidence),
  "最終入場と退場開始には会場名と出典が必要です")
  .refine(p => !p.end_at || Date.parse(p.start_at) < Date.parse(p.end_at), "プログラム終了時刻が不正です");

export const location = z.strictObject({
  name: label, address: label.optional(), setting: z.enum(["indoor","outdoor","mixed","unknown"]).optional(),
  entrance: label.optional(), nearest_stop: label.optional(), source_url: url,
  // Coordinates in a notice are evidence only. Never use these as a verified map pin.
  reported_point: z.strictObject({
    latitude: z.number().min(-90).max(90), longitude: z.number().min(-180).max(180),
  }).optional(),
});

export const edition = z.strictObject({
  name: label, date: z.iso.date(), end_date: z.iso.date().optional(), venue: label,
  source_url: url, observations: z.array(observation).max(40),
}).refine(e => !e.end_date || e.end_date >= e.date, "過去回の終了日が不正です");

export function observationsFit(date: string, end: string | undefined, values: z.infer<typeof observation>[]) {
  return values.every(o => (!o.day || (o.day >= date && (!end || o.day <= end))) &&
    (o.metric !== "actual_attendance" || jstDate(Date.parse(o.observed_at)) >= date));
}

// Keep the two clocks independent. This is a strict eligibility filter, not a verified forecast.
export function knownAt(o: z.infer<typeof observation>, fetchedAt: string, cutoff: string) {
  const time = Date.parse(cutoff);
  return !!o.published_at && [o.published_at, o.observed_at, fetchedAt].every(t => Date.parse(t) <= time);
}
