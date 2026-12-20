import { z } from "zod";
import { decision } from "./contract.js";
import type { Turn } from "./contract.js";
import { firstObservationHour, readTime } from "./time.js";

// The model can classify the relation between literal time mentions, not supply
// coordinates, timestamps, numbers, tool arguments or map commands.
export const intent = z.strictObject({
  view: decision,
  time: z.enum(["inherit", "hour", "range", "pair", "ask"]),
  aggregation: z.enum(["unspecified", "sum", "mean", "peak", "hour"]),
});
export type Intent = z.infer<typeof intent>;

export function interpret(t: Turn, choice: Intent) {
  const first = firstObservationHour(t.candidate.date);
  const literal = readTime(t.text, t.base.hour, undefined, first);
  const completed = readTime(t.text, t.base.hour, t.history.at(-1), first);
  const continuation = completed.kind === "range" && literal.kind !== "range" &&
    completed.from === t.candidate.from && completed.to === t.candidate.to &&
    ["sum", "mean"].includes(t.candidate.metric);
  const time = continuation ? completed : literal;
  // The last message supplies just one hour, even when both turns form a range.
  const singleReply = continuation && choice.time === "hour";
  const mismatch = time.kind === "ask" || choice.time === "ask" ||
    (!singleReply && choice.time !== "inherit" && time.kind !== "inherit" && time.kind !== choice.time);
  if (mismatch || (time.kind === "inherit" && choice.time !== "inherit" && t.need === "direct")) {
    return { choice: "clarify" as const, clarifyTime: true as const };
  }
  // Changing the aggregate is safe only for an existing interval. Never replace
  // an explicit sum/mean, change a ranking after computing it, or rewrite a tool call.
  const p = t.candidate;
  if (choice.view !== "analysis" && choice.view !== "clarify" && t.need === "direct" && ["compare", "chart", "when", "filter"].includes(p.view) &&
      (p.metric === "sum" || p.metric === "mean") && !/合計|平均|総数|累計/.test(t.text) &&
      (choice.aggregation === "sum" || choice.aggregation === "mean") && literal.kind === "range") {
    return { choice: choice.view, metric: choice.aggregation };
  }
  return { choice: choice.view };
}
