import { z } from "zod";

const date = z.iso.date();
const clock = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const slot = z.strictObject({
  start: clock, end: clock, endDayOffset: z.union([z.literal(0), z.literal(1)]),
});
const slots = z.array(slot).min(1).refine(values => {
  const sorted = [...values].sort((a,b) => a.start.localeCompare(b.start));
  return sorted.every((s,i) => {
    const previous = sorted[i-1];
    return (s.endDayOffset === 1 || s.start < s.end) &&
      (!previous || (previous.endDayOffset === 0 && previous.end <= s.start));
  });
}, "開催枠の前後関係と重複を確認してください");

const condition = z.discriminatedUnion("kind", [
  z.strictObject({kind:z.literal("date"), date}),
  z.strictObject({kind:z.literal("range"), startDate:date, endDate:date}),
  z.strictObject({
    kind:z.literal("weekday"),
    days:z.array(z.enum(["mon","tue","wed","thu","fri","sat","sun"])).max(7),
    holiday:z.enum(["exclude","also","only"]),
  }).refine(c => (c.holiday === "only" ? !c.days.length : c.days.length > 0) &&
    new Set(c.days).size === c.days.length, "曜日と祝日条件を確認してください"),
]);
const rule = z.strictObject({
  id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  venue: z.string().trim().min(1).max(160).optional(),
  performanceStart: z.iso.datetime({offset:true}).optional(),
  condition,
  result: z.discriminatedUnion("status", [
    z.strictObject({status:z.literal("open"), slots}),
    z.strictObject({status:z.literal("closed")}),
    z.strictObject({status:z.literal("unknown")}),
  ]),
  source: z.strictObject({
    url: z.url({protocol:/^https?$/}).max(1500).refine(value => {
      if (!/^https?:\/\//i.test(value) || !URL.canParse(value)) return false;
      const u = new URL(value);
      return u.hostname.includes(".") && !u.username && !u.password;
    }),
    fetchedAt: z.iso.datetime({offset:true}).refine(t => Date.parse(t) <= Date.now(), "取得日時が未来です"),
  }),
});
export type HourRule = z.infer<typeof rule>;
export const hourRules = z.array(rule).refine(rules => new Set(rules.map(r => r.id)).size === rules.length,
  "同じ候補の時刻ルールIDが重複しています").optional();

export function withinPeriod(item: {date:string; end_date?:string; hourRules?:HourRule[]}) {
  return item.hourRules?.every(({condition:c}) => {
    if (c.kind === "weekday") return true;
    const [start,end] = c.kind === "date" ? [c.date,c.date] : [c.startDate,c.endDate];
    return item.date <= start && start <= end && end <= (item.end_date ?? item.date);
  }) ?? true;
}
