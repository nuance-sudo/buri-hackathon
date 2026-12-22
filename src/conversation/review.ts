import { z } from "zod";
import { purpose, purposeForTurn, resolvePurpose, type Purpose, type Turn } from "./contract.js";
import { intent } from "./interpret.js";
import { firstObservationHour, readTime } from "./time.js";

export const choices = z.strictObject({
  purpose,
  time: intent.shape.time,
  aggregation: intent.shape.aggregation,
});
export type Choices = z.infer<typeof choices>;
export type Field = keyof Choices;

const confidence = z.number().min(0).max(1).nullable().default(null);
export const decisionAnswers = z.strictObject({
  purpose: z.strictObject({ choice: purpose, confidence }),
  time: z.strictObject({ choice: choices.shape.time, confidence }),
  aggregation: z.strictObject({ choice: choices.shape.aggregation, confidence }),
});
export type Answers = z.infer<typeof decisionAnswers>;

type Reason = "accept" | "boundary" | "low" | "missingConfidence" | "conflict";
export type Trace = {
  phase: Turn["phase"];
  first?: Pick<Answers, "purpose"> & Partial<Omit<Answers, "purpose">>;
  reason: Reason | "preview" | "missingSlot" | "unresolved" | "invalidReview" | "reviewFailed" |
    "resolve" | "invalidResolution" | "invalidResponse" | "invalidTool" | "noBudget" | "fixed" | "legacy";
  finalPurpose?: Purpose;
  finalOperation?: string;
  finalView?: string;
  calls: { decide: number; review: number; analyze: number };
};

export function parseReview(raw: unknown, requested: readonly Field[]): Partial<Choices> {
  const patch = choices.partial().parse(raw);
  if (Object.keys(patch).length !== requested.length || requested.some(k => patch[k] === undefined))
    throw new Error("Invalid review fields");
  return patch;
}

// Only inspect axes that can affect this result. In particular, a difference
// between two individual hours has no range aggregation to review.
export function evidence(t: Turn) {
  const first = firstObservationHour(t.candidate.date);
  const literal = readTime(t.text, t.base.hour, undefined, first);
  const completed = readTime(t.text, t.base.hour, t.history.at(-1), first);
  const continuation = completed.kind === "range" && literal.kind !== "range" &&
    completed.from === t.candidate.from && completed.to === t.candidate.to &&
    ["sum", "mean"].includes(t.candidate.metric);
  const time = continuation ? completed : literal;
  const fields: Field[] = ["purpose"];
  if (time.kind !== "inherit") fields.push("time");
  const range = t.candidate.metric === "sum" || t.candidate.metric === "mean";
  const explicit = /合計|総数|累計/.test(t.text) ? "sum" : /時間平均|時間[当あ]たり|毎時|平均/.test(t.text) ? "mean" : null;
  // Resizing a selected interval keeps its aggregation unless the user
  // names a different unit. A model guess must not silently replace it.
  const inheritedUnit = t.base.metric === "mean" || t.base.metric === "sum";
  const canAggregate = !continuation && time.kind !== "pair" && range &&
    (explicit !== null || (!inheritedUnit && time.kind === "range")) && t.candidate.view !== "usual";
  if (canAggregate) fields.push("aggregation");
  const pair = time.kind === "pair" ? time.slots : time.kind === "inherit" ? t.base.slots : undefined;
  const mismatch = t.slots && pair && (t.slots[0] !== pair[0] || t.slots[1] !== pair[1]);
  const missing = t.need === "clarify" || time.kind === "ask" || !!mismatch;
  const local = t.purpose ?? purposeForTurn(t);
  function conflicts(key: Field, selected: Choices) {
    switch (key) {
      case "time": return selected.time !== time.kind && !(continuation && selected.time === "hour");
      case "aggregation": return explicit !== null && selected.aggregation !== explicit;
      case "purpose": {
        if (resolvePurpose(t, selected.purpose).need === "clarify") return true;
        // A model can identify an open-ended request for explanation. It must
        // not turn explicit comparisons, arithmetic or time series into one.
        if (local === selected.purpose) return false;
        // A topic such as 試食 can trigger the advice heuristic even when
        // the user explicitly requests a time series for the selected site.
        if (t.need === "explain" && selected.purpose === "read.series" &&
            t.candidate.view === "chart" && t.candidate.metric === "hour" &&
            !t.slots && !t.candidate.baseline && /推移|時系列|時間別|時刻別|グラフ/.test(t.text))
          return false;
        if (selected.purpose === "explain.result" && ["map", "find", "filter", "when"].includes(t.candidate.view))
          return true;
        return t.need !== "direct" || local !== "read.value" ||
          !["read.series", "explain.result"].includes(selected.purpose) ||
          /合計|総数|累計|平均|何件|何人/.test(t.text);
      }
    }
  }
  return { fields, conflicts, missing, time, canAggregate };
}

export function reviewFields(t: Turn, first: Answers, threshold: number) {
  const { fields, conflicts, missing, time, canAggregate } = evidence(t);
  const selected: Choices = { purpose: first.purpose.choice, time: first.time.choice,
    aggregation: first.aggregation.choice };
  const requested: Field[] = [];
  let reason: Reason = "accept";
  for (const key of fields) {
    const score = first[key].confidence;
    const issue = conflicts(key, selected) ? "conflict" : score == null ? "missingConfidence" :
      score < threshold ? "low" : score === threshold ? "boundary" : null;
    if (!issue) continue;
    if (reason === "accept" || issue === "conflict") reason = issue;
    requested.push(key);
  }
  return { selected, requested, reason, conflicts, missing, time, canAggregate };
}
