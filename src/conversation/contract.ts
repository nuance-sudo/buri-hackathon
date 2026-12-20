import { z } from "zod";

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
  all: z.boolean(),
  zoom: z.int().min(-1).max(1),
}).refine(p => p.view !== "usual" || (!p.forecast && p.metric !== "peak"))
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

export const turn = z.strictObject({
  phase: z.enum(["preview", "submit"]),
  text: z.string().trim().min(1).max(600),
  base: selection,
  candidate: selection,
  history: z.array(z.string().max(600)).max(2),
  need: z.enum(["direct", "clarify", "minimum", "rate", "share", "hours", "best", "explain"]),
  slots: z.tuple([hour, hour]).optional(),
  ratio: z.number().min(0).max(100).optional(),
}).refine(t => (t.need === "hours") === !!t.slots && (t.need === "share") === (t.ratio !== undefined));
export type Turn = z.infer<typeof turn>;
export const response = z.strictObject({
  provider: z.enum(["fixed", "decisions"]),
  choice: decision,
  clarifyTime: z.literal(true).optional(),
  metric: z.enum(["sum", "mean"]).optional(),
  agent: z.enum(["fixed", "bedrock"]).optional(),
  tool: toolCall.optional(),
});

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
