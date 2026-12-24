import { z } from "zod";
import type { Selection } from "./contract.js";
import { firstObservationHour } from "./time.js";

const field = z.enum(["place", "date", "forecast", "time", "age", "metric", "baseline", "ratio"]);
const op = z.enum(["KEEP", "SET", "CLEAR", "UNKNOWN"]);
const id = z.string().regex(/^[a-zA-Z][a-zA-Z0-9_-]{0,31}$/).refine(s => s !== "unavailable");
const offset = z.int().min(0).max(600);
const anchor = z.strictObject({ source: z.enum(["text", "pending"]), span: z.tuple([offset, offset]) });
const candidate = anchor.extend({
  id, anchors: z.array(anchor).length(2).optional(),
  value: z.string().min(1).max(48),
});
const spec = z.strictObject({ field, op, candidates: z.array(candidate).max(8) });
const change = z.strictObject({ field, op, id: id.optional() })
  .refine(c => (c.op === "SET") === (c.id !== undefined));
const distinct = (items: { field: string }[]) => new Set(items.map(item => item.field)).size === items.length;
export const conditionSpecs = z.array(spec).max(field.options.length).refine(distinct);
export const conditionChanges = z.array(change).max(field.options.length).refine(distinct);
export type ConditionField = z.infer<typeof field>;
export type ConditionSpec = z.infer<typeof spec>;
export type ConditionChange = z.infer<typeof change>;

// A correction can contain two genuine candidates. Retain both spans so
// that the model can point to a mention, and reject the negated one.
export function metricAlternatives(text: string): ConditionSpec | undefined {
  const hits = [...text.matchAll(/合計|総数|累計|平均/g)];
  if (hits.length !== 2 || (hits[0][0] === "平均") === (hits[1][0] === "平均")) return;
  const bridge = text.slice(hits[0].index + hits[0][0].length, hits[1].index).replace(/[\s、,]/g, "");
  if (!/^(?:じゃなくて?|ではなくて?|でなくて?|から|を)(?:1時間あたりの)?$/.test(bridge)) return;
  return { field: "metric", op: "SET", candidates: hits.reverse().map((hit, i) => ({
    id: "metric" + (i + 1), source: "text", span: [hit.index, hit.index + hit[0].length],
    value: hit[0] === "平均" ? "mean" : "sum",
  })) };
}

type Projection = { candidate: Selection; ratio?: number; slots?: number[]; need?: string };
// These values are for checking a projection. Neither provider returns a value.
export function conditionValue(t: Projection, key: ConditionField): string {
  const p = t.candidate;
  switch (key) {
    case "place": return p.view === "rank" && p.area ? "area:" + p.area : p.areaIds ? "area:" + p.areaIds.join(",") : p.places.join(",");
    case "date": return p.date;
    case "forecast": return String(!!p.forecast);
    case "time": {
      const pair = t.slots ?? p.slots;
      if (pair) return "pair:" + pair.join(",");
      return p.metric === "hour" && t.need !== "best" ? "h" + p.hour : "range:" + p.from + "-" + p.to;
    }
    case "age": return p.age == null ? "all" : String(p.age);
    case "metric": return p.metric;
    case "baseline": return t.slots ? "pair" : p.baseline ?? "none";
    case "ratio": return t.ratio === undefined ? "none" : String(t.ratio);
  }
}

type Input = Projection & { base: Selection; text: string; history: string[]; conditions?: ConditionSpec[] };
export function validConditions(t: Input) {
  const used = new Set<string>();
  const p = t.candidate;
  const first = firstObservationHour(p.date);
  for (const spec of t.conditions ?? []) {
    if ((spec.op === "SET") !== !!spec.candidates.length) return false;
    if (spec.op === "CLEAR" && !["age", "time", "baseline"].includes(spec.field)) return false;
    if (spec.op === "SET") {
      if (spec.field === "ratio" && t.ratio === undefined) return false;
      if (spec.field === "age" && p.age === null) return false;
      if (spec.field === "time" && (p.hour < first || (p.metric !== "hour" && p.from < first) ||
          (t.slots ?? p.slots)?.some(h => h < first))) return false;
    }
    if (spec.op === "KEEP" && conditionValue(t, spec.field) !==
        conditionValue({ candidate: t.base }, spec.field)) return false;
    for (const c of spec.candidates) {
      if (used.has(c.id)) return false;
      if (spec.field === "metric" && spec.candidates.length > 1) {
        const matches = metricAlternatives(t.text)?.candidates;
        if (t.need !== "direct" || p.view === "usual" || !["sum", "mean"].includes(p.metric) ||
            !matches || matches.length !== spec.candidates.length || c.source !== "text" ||
            !matches.some(m => m.id === c.id && m.value === c.value && m.span.every((n, i) => c.span[i] === n))) return false;
      } else if (c.value !== conditionValue(t, spec.field)) return false;
      for (const { source, span: [start, end] } of [c, ...c.anchors ?? []]) {
        const text = source === "text" ? t.text : t.history.at(-1);
        if (!text || start >= end || end > text.length || !text.slice(start, end).trim()) return false;
      }
      used.add(c.id);
    }
  }
  return true;
}

// The rendering plan includes locally derived data (chart, rank, observation bounds).
// Never accept a new plan from a model. Authorize its effects as one unit, by field.
export function applyConditions(t: Input, changes: ConditionChange[]) {
  if (!t.conditions || changes.length !== t.conditions.length || !validConditions(t) ||
      !conditionChanges.safeParse(changes).success) return;
  const p = { ...t.candidate };
  const has = (field: ConditionField) => changes.some(c => c.field === field && c.op !== "KEEP");
  const b = t.base;
  // A local parser can prepare a different rendering, but it must not carry
  // an incidental reset through a successful decision about another field.
  if (!has("place") && p.view !== "rank" && t.need !== "best" && t.need !== "minimum" &&
      conditionValue(t, "place") !== conditionValue({ candidate: b }, "place")) return;
  if (!has("age") && p.age !== b.age) return;
  if (!has("date") && p.date !== b.date && !has("baseline")) return;
  if (!has("forecast") && !!p.forecast !== !!b.forecast && !has("date")) return;
  if (!has("time") && !has("date") && !has("metric") && t.need !== "best" && p.metric !== "peak" &&
      (p.hour !== b.hour || p.from !== b.from || p.to !== b.to)) return;
  if (!has("metric") && !has("time") && !has("date") && p.metric !== b.metric &&
      p.view !== "usual" && p.view !== "rank" && t.need === "direct") return;
  for (const spec of t.conditions) {
    const choice = changes.find(c => c.field === spec.field);
    if (!choice || choice.op === "UNKNOWN" || choice.op !== spec.op) return;
    if (choice.op === "SET") {
      const picked = spec.candidates.find(c => c.id === choice.id);
      if (!picked) return;
      if (spec.field === "metric" && spec.candidates.length > 1) {
        if (metricAlternatives(t.text)?.candidates[0].id !== picked.id ||
            (picked.value !== "sum" && picked.value !== "mean")) return;
        p.metric = picked.value;
      }
    }
    if (choice.op === "CLEAR") {
      if (spec.field === "time" && (p.from !== firstObservationHour(p.date) || p.to !== 23 ||
          p.hour !== Math.max(firstObservationHour(p.date), b.hour) || p.slots || p.metric === "hour")) return;
      if (spec.field === "age" && p.age !== null) return;
      if (spec.field === "baseline" && p.baseline) return;
    }
  }
  return p;
}
