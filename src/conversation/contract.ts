import { sample, analysisPlan } from "./analysis.js";
import { z } from "zod";
import { conditionChanges, conditionSpecs, validConditions } from "./conditions.js";
import { isChangeRate, parseProportion } from "./proportion.js";

export const maxTurnBytes = 16 * 1024;
const hour = z.int().min(0).max(23);
const place = z.string().regex(/^(0[1-9]|1[0-9]|2[0-7])$/);
const cards = ["find", "compare", "when", "filter", "chart", "rank", "weather", "event", "usual", "tram", "map"] as const;
export const decision = z.enum([...cards, "analysis", "clarify"]);
export type Decision = z.infer<typeof decision>;

// Only this projection crosses the model boundary. Coordinates, URLs, rows and camera
// transforms never come back from a model. A place is always resolved in the loaded snapshot.
export const selection = z.strictObject({
  view: z.enum([...cards, "home", "help"]),
  places: z.array(place).min(1).max(2).refine(ids => new Set(ids).size === ids.length),
  date: z.iso.date(),
  forecast: z.boolean().optional(),
  hour, from: hour, to: hour,
  age: z.int().min(0).max(9).nullable(),
  metric: z.enum(["hour", "sum", "mean", "peak"]),
  areaIds: z.array(z.enum(["1", "2"])).min(1).max(2).refine(ids => new Set(ids).size === ids.length).optional(),
  area: z.enum(["1", "2"]).nullable(),
  baseline: z.enum(["pair", "week", "usual"]).optional(),
  slots: z.tuple([hour, hour]).refine(([a, b]) => a !== b).optional(),
  all: z.boolean(),
  zoom: z.int().min(-1).max(1),
}).refine(p => (p.baseline === "pair") === !!p.slots)
  .refine(p => p.view !== "usual" || (!p.forecast && p.metric !== "peak"))
  .refine(p => p.from <= p.to && (p.metric === "hour" || (p.hour >= p.from && p.hour <= p.to)));

export type Selection = z.infer<typeof selection>;
export const operations = {
  comparePlaces: ["minimum", "rate", "share", "compare"],
  timeSeries: ["hours", "best", "series"],
  transitAccess: ["access"],
} as const;
export const toolCall = z.discriminatedUnion("name", [
  z.strictObject({ name: z.literal("comparePlaces"), operation: z.enum(operations.comparePlaces) }),
  z.strictObject({ name: z.literal("timeSeries"), operation: z.enum(operations.timeSeries) }),
  z.strictObject({ name: z.literal("transitAccess"), operation: z.enum(operations.transitAccess) }),
]);
export type ToolCall = z.infer<typeof toolCall>;

export const purpose = z.enum(["read.value", "read.series", "compare.difference", "compare.rate",
  "rank.order", "derive.proportion", "explain.result", "clarify"]);
export type Purpose = z.infer<typeof purpose>;
const need = z.enum(["direct", "clarify", "minimum", "rate", "share", "hours", "best", "explain"]);
export const resolution = z.enum(["share", "rate", "week", "top", "all", "sum", "mean", "selected",
  "series", "compare", "morning", "am", "noon", "afternoon", "evening", "night", "candidate", "unavailable"])
  .or(z.string().regex(/^h(?:[0-9]|1[0-9]|2[0-3])$/));
const hint = z.enum(["intent", "least", "aggregation", "rate", "attribute", "hour", "start", "end",
  "unknown", "time", "compare", "candidate"]);
export const turn = z.strictObject({
  version: z.literal(2).optional(),
  purpose: purpose.optional(),
  phase: z.enum(["preview", "submit"]),
  text: z.string().trim().min(1).max(600),
  sample: sample.optional(),
  analysisOnly: z.literal(true).optional(),
  base: selection,
  candidate: selection,
  history: z.array(z.string().max(600)),
  need,
  conditions: conditionSpecs.optional(),
  hint: hint.optional(),
  options: z.array(resolution).min(2).max(26)
    .refine(values => new Set(values).size === values.length && values.includes("unavailable")).optional(),
  slots: z.tuple([hour, hour]).optional(),
  ratio: z.number().min(0).max(100).optional(),
}).refine(t => t.version === 2 || !t.purpose)
  .refine(t => !t.analysisOnly || (t.version === 2 && t.phase === "submit" &&
    !!t.conditions && !t.options && !t.sample &&
    ((t.need === "explain" && t.purpose === "explain.result") ||
     (t.need === "best" && t.purpose === "rank.order"))))
  .refine(t => !t.conditions || (t.version === 2 && t.phase === "submit" &&
    !t.options?.includes("candidate") && !["start", "end", "hour", "attribute"].includes(t.hint ?? "") &&
    validConditions(t)))
  .refine(t => {
    if (!t.options && !t.hint) return true;
    if (t.version !== 2 || t.phase !== "submit" || !t.options || !t.hint) return false;
    if (t.need === "clarify") return t.hint !== "candidate" && !t.options.includes("candidate");
    return t.hint === "candidate" && t.options.length === 2 && t.options.includes("candidate");
  })
  .refine(t => (t.need === "hours") === !!t.slots && (t.need === "share") === (t.ratio !== undefined));
export type Turn = z.infer<typeof turn>;
export const response = z.strictObject({
  provider: z.enum(["fixed", "decisions", "bedrock"]),
  action: resolution.optional(),
  conditions: conditionChanges.optional(),
  completion: resolution.optional(),
  version: z.literal(2).optional(),
  purpose: purpose.optional(),
  need: need.optional(),
  clarifyField: z.enum(["purpose", "time", "aggregation"]).optional(),
  choice: decision,
  clarifyTime: z.literal(true).optional(),
  metric: z.enum(["sum", "mean"]).optional(),
  agent: z.enum(["fixed", "bedrock"]).optional(),
  tool: toolCall.optional(),
  analysis: analysisPlan.optional(),
}).refine(r => r.provider === "bedrock"
  ? r.version === 2 && r.choice === "analysis" && !!r.action && Object.keys(r).length === 4
  : r.action === undefined)
  .refine(r => (!r.conditions || r.version === 2) && (!r.completion ||
    (!!r.conditions && r.choice === "clarify" && r.completion !== "candidate" && r.completion !== "unavailable")));

// Purpose describes the result, independently of the component rendering it.
// Do not infer a percentage change from a numeric factor such as "5%で".
export function purposeForTurn(t: Turn): Purpose {
  const q = t.text.normalize("NFKC").replace(/\s/g, "");
  const proportion = parseProportion(q);
  if (t.need === "share" || proportion?.kind === "valid") return "derive.proportion";
  if (t.need === "rate" || isChangeRate(q)) return "compare.rate";
  if (t.need === "hours") return "compare.difference";
  if (t.need === "minimum" || t.need === "best") return "rank.order";
  if (t.need === "explain") return "explain.result";
  if (t.need === "clarify") {
    if (proportion?.kind === "invalid") return "derive.proportion";
    if (/合計|平均|累計|総数/.test(q)) return "read.value";
    if (/グラフ|折れ線|推移|時系列/.test(q)) return "read.series";
    if (/比較|比べ|差/.test(q)) return "compare.difference";
    return "clarify";
  }
  if (t.candidate.view === "rank" || t.candidate.metric === "peak") return "rank.order";
  if (/推移|時系列|時間別|時刻別|グラフ|折れ線/.test(q)) return "read.series";
  if (t.candidate.view === "usual" || /前週比|先週比|比較|比べ|差|違い|何件違う|vs/.test(q)) return "compare.difference";
  return "read.value";
}

// Both peers derive the operation from the selected purpose and available operands.
// A model cannot invent slots or factors, or bypass a missing local prerequisite.
export function resolvePurpose(t: Turn, selected: Purpose): Turn {
  const { slots, ratio, ...input } = t;
  const ask: Turn = { ...input, need: "clarify", purpose: "clarify" };
  if (t.need === "clarify") return { ...ask, purpose: selected };
  if (selected === "clarify") return ask;
  if (t.need === "direct" && (t.candidate.view === "home" || t.candidate.view === "help")) return ask;
  if (selected === "derive.proportion") {
    const factor = parseProportion(t.text);
    return ratio === undefined || !factor || factor.kind === "invalid" || factor.ratio !== ratio
      ? ask : { ...t, purpose: selected, need: "share" };
  }
  if (selected === "compare.rate" || selected === "compare.difference") {
    if (slots) return { ...t, purpose: selected, need: "hours" };
    if (selected === "compare.rate") {
      if (t.candidate.view === "usual") return { ...input, purpose: selected, need: "direct" };
      return t.need === "rate" || t.candidate.view === "event"
        ? { ...input, purpose: selected, need: "rate" } : ask;
    }
    if (!["compare", "event", "usual"].includes(t.candidate.view) && t.need !== "direct") return ask;
  }
  if (selected === "rank.order") {
    if (t.need === "minimum" || t.need === "best") return { ...t, purpose: selected };
    if (t.candidate.view !== "rank" && t.candidate.metric !== "peak") return ask;
  }
  if (selected === "explain.result" && (t.need === "direct" || t.need === "explain"))
    return { ...input, purpose: selected, need: "explain" };
  if (t.need !== "direct" && t.need !== "explain") return ask;
  return { ...input, purpose: selected, need: "direct" };
}

export function expectedTool(t: Turn): ToolCall {
  switch (t.need) {
    case "minimum": case "share": case "rate": return { name: "comparePlaces", operation: t.need };
    case "hours": case "best": return { name: "timeSeries", operation: t.need };
    default:
      if (t.candidate.view === "tram") return { name: "transitAccess", operation: "access" };
      if (t.candidate.view === "chart" || t.candidate.metric === "peak") return { name: "timeSeries", operation: "series" };
      return { name: "comparePlaces", operation: "compare" };
  }
}

// A component choice cannot discard a comparison axis or bypass an outstanding question.
export function reconcile(t: Turn, choice: Decision): Decision {
  if (t.need === "clarify" || choice === "clarify") return "clarify";
  if (t.need !== "direct") return "analysis";
  const view = t.candidate.view;
  if (view === "home" || view === "help") return "clarify";
  if (view === "compare" && t.candidate.areaIds) return view;
  // A usual-day comparison already has a complete, deterministic read operation.
  if (view === "usual" || choice === view) return view;
  if (choice === "analysis" && !["map", "find"].includes(view)) return "analysis";
  // These cards share the same summary and time plot. Keep explicit axes (e.g. week vs week).
  if (["when", "filter", "compare"].includes(view) && choice === "chart") return choice;
  if (view === "when" && choice === "compare" && t.candidate.places.length === 2) return choice;
  return view;
}
