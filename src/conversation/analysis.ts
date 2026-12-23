import { z } from "zod";
import type { Turn } from "./contract.js";
import { compareValues } from "./operations.js";

export const agentRuns = { dailyPerUser: 3, eventTotal: 100 } as const;

// The projection is bounded to the selected sites. No model gets a URL, a query,
// a full snapshot, or the ability to choose a different date or location.
const count = z.int().min(0).max(1_000_000_000).nullable();
const value = z.number().min(0).max(24_000_000_000).nullable();
export const sample = z.strictObject({
  version: z.string().min(1).max(128),
  sites: z.array(z.strictObject({
    id: z.string().regex(/^\d{2}$/),
    current: value,
    previous: z.array(value).length(4),
    hourly: z.array(count).max(24),
    departures: count,
  })).min(1).max(2),
  rain: z.number().min(0).max(1000).nullable(),
  priorRain: z.number().min(0).max(1000).nullable(),
  festival: z.boolean(),
});
export type Sample = z.infer<typeof sample>;

export const focus = z.enum(["unknown", "rain", "festival", "hourly"]);
export const maxAnalysisReads = 10;
const readName = z.enum(["week", "usual", "hourly", "surroundings"]);
export type ReadName = z.infer<typeof readName>;
export const analysisPlan = z.strictObject({
  version: sample.shape.version,
  reads: z.array(readName).min(1).max(maxAnalysisReads),
  focus,
});
export type AnalysisPlan = z.infer<typeof analysisPlan>;

export function analysisKind(t: Turn) {
  const p = t.candidate;
  if (t.version !== 2 || t.phase !== "submit" || p.forecast || p.areaIds || p.metric === "peak" ||
      p.baseline === "pair" || ["tram", "rank", "map", "home", "help"].includes(p.view)) return;
  const text = t.text.normalize("NFKC");
  if (t.need === "best" && t.purpose === "rank.order" &&
      /出店|下見|販売|売る|現地調査|視察|おすすめ|どこで何時|何時にどこ/.test(text)) return "best";
  if (t.need === "explain" && t.purpose === "explain.result" &&
      /なぜ|なんで|何故|原因|理由|要因|背景|どうして|影響/.test(text) &&
      (p.view === "event" || t.base.view === "event" || /増|減|多|少|差|変化|落ち|0件|先週|前週|普段/.test(text)))
    return "explain";
}

// Stable order also picks the same representative hour for tied counts in
// the browser and the tools. Missing hours never compete with a measured zero.
export function rankHours(from: number, sites: Pick<Sample["sites"][number], "id" | "hourly">[]) {
  return sites.flatMap(({ id, hourly }) => hourly.flatMap((n, i) =>
    n === null ? [] : [{ id, hour: from + i, count: n }])).sort((a, b) => b.count - a.count);
}

export function analysisReads(t: Turn, data: Sample) {
  const p = t.candidate;
  const kind = analysisKind(t);
  if (!kind || p.places.length !== data.sites.length || data.sites.some((site, i) =>
    site.id !== p.places[i] || site.hourly.length !== (kind === "best" ? p.to - p.from + 1 : 0)))
    throw Error("Mismatched analysis scope");
  const ranked = rankHours(p.from, data.sites);
  const top = ranked[0];
  const comparison = kind === "best" ? data.sites.filter(site => site.id === top?.id) : data.sites;
  return {
    week: () => comparison.map(({ id, current, previous: [before] }) => {
      const now = top?.count ?? current;
      return { id, hour: top?.hour, current: now, before, difference: compareValues(before, now).difference };
    }),
    usual: () => comparison.map(({ id, previous }) => {
      const values = previous.filter(n => n !== null);
      return { id, hour: top?.hour, validDays: values.length, average: values.length ?
        values.reduce((a, b) => a + b, 0) / values.length : null };
    }),
    hourly: () => ranked,
    surroundings: () => ({
      rain: data.rain, priorRain: data.priorRain, festival: data.festival,
      scheduledDepartures: data.sites.map(({ id, departures }) => ({ id, departures })),
    }),
  };
}

export function supportsCause(data: Sample, plan: AnalysisPlan, reads: ReturnType<typeof analysisReads>) {
  if (plan.focus !== "festival" && plan.focus !== "rain") return true;
  if (!plan.reads.includes("surroundings") || !reads.week().some(row => row.difference)) return false;
  return plan.focus === "festival" ? data.festival :
    data.rain != null && data.priorRain != null && data.rain !== data.priorRain;
}

// Both ends verify the evidence references. No generated numbers, prose or map
// commands cross the response boundary. The client renders from its own rows.
export function verifyAnalysis(t: Turn, data: Sample, plan: AnalysisPlan) {
  const reads = analysisReads(t, data);
  const best = analysisKind(t) === "best";
  const has = (key: ReadName) => plan.reads.includes(key);
  if (plan.reads.length > maxAnalysisReads || plan.version !== data.version || best !== (plan.focus === "hourly") ||
      (best ? !has("hourly") || has("surroundings") : has("hourly") || !has("week")) ||
      !supportsCause(data, plan, reads))
    throw Error("Unsupported analysis");
  return reads;
}
