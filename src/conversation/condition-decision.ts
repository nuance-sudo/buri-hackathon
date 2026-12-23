import { z } from "zod";
import { decision, expectedTool, purpose, purposeForTurn, reconcile, resolvePurpose, type Turn, type response } from "./contract.js";
import { applyConditions, metricAlternatives, type ConditionChange, type ConditionField } from "./conditions.js";
import { evidence, type Trace } from "./review.js";

const labels: Record<ConditionField, string> = {
  place: "観測地点またはエリア", date: "対象日", forecast: "実測と予測の区別",
  time: "時刻・時間帯・比較する2時刻", age: "年代または性別", metric: "集計方法",
  baseline: "比較基準", ratio: "この回答で掛ける割合",
};
const operations = {
  KEEP: "指定なし。現在の条件を維持", SET: "今回指定された値を採用。同じ値の再指定も含む",
  CLEAR: "絞り込みを明示的に解除", UNKNOWN: "必要な情報が不足して判断できない",
};
const entry = z.strictObject({ choice: z.string(), confidence: z.number().min(0).max(1).nullable().default(null) });
export class InvalidConditionAnswer extends Error {}
export type ConditionAnswers = Record<string, z.infer<typeof entry>>;
type Choices = Record<string, string>;

function question(name: string, instructions: string, options: Record<string, string>) {
  return { type: "choice", name, instructions,
    choices: Object.entries(options).map(([value, description]) => ({ value, description })) };
}
export function conditionQuestions(t: Turn, resolutions: Record<string, string>) {
  const result = [];
  for (const { field, candidates } of t.conditions ?? []) {
    result.push(question("op_" + field, labels[field] +
      "の操作。直前の確認に答えたときはその依頼も考慮する。終日の合計は時間帯と集計方法の指定。", operations));
    if (!candidates.length) continue;
    const values: Record<string, string> = { unavailable: "該当なし、または操作がSET以外" };
    for (const c of candidates) {
      const words = (c.anchors ?? [c]).map(({ source, span }) => {
        const message = source === "text" ? t.text : t.history.at(-1)!;
        return (source === "text" ? "今回" : "確認中") + "の「" + message.slice(...span) + "」";
      });
      values[c.id] = words.join("と") + "に対応する " + c.value;
    }
    result.push(question("value_" + field, labels[field] + "の候補ID。SETのときだけ選ぶ。", values));
  }
  if (t.options) result.push(question("completion", "確認項目 " + t.hint +
    " を明示内容から補える場合のみ選ぶ。推測が必要なら unavailable。",
  Object.fromEntries(t.options.map(v => [v, resolutions[v] ?? v + "時台"]))));
  return result;
}

// Use the exact same finite domains for Decisions, the fixed adapter and a partial review.
export function domains(t: Turn): Record<string, readonly string[]> {
  const d: Record<string, readonly string[]> = { purpose: purpose.options };
  for (const spec of t.conditions ?? []) {
    d["op_" + spec.field] = Object.keys(operations);
    if (spec.candidates.length) d["value_" + spec.field] = ["unavailable", ...spec.candidates.map(c => c.id)];
  }
  if (t.options) d.completion = t.options;
  return d;
}

export function parseConditionAnswers(t: Turn, raw: unknown): ConditionAnswers {
  const allowed = domains(t);
  const parsed = z.record(z.string(), entry).safeParse(raw);
  if (!parsed.success) throw new InvalidConditionAnswer();
  const answers = parsed.data;
  if (Object.keys(answers).length !== Object.keys(allowed).length ||
      Object.keys(allowed).some(k => !allowed[k].includes(answers[k]?.choice))) throw new InvalidConditionAnswer("Unexpected choice");
  return answers;
}

export function fixedConditionAnswers(t: Turn, confidence = .99): ConditionAnswers {
  const selected: Choices = { purpose: t.purpose ?? purposeForTurn(t) };
  for (const spec of t.conditions ?? []) {
    selected["op_" + spec.field] = spec.op;
    if (spec.candidates.length) selected["value_" + spec.field] = spec.candidates[0].id;
  }
  if (t.options) selected.completion = t.options.length === 2
    ? t.options.find(o => o !== "unavailable")! : "unavailable";
  return Object.fromEntries(Object.entries(selected).map(([key, choice]) => [key, { choice, confidence }]));
}

export function verifiedPatch(t: Turn, fields: string[], raw: unknown): Choices {
  const allowed = domains(t);
  const parsed = z.record(z.string(), z.string()).safeParse(raw);
  if (!parsed.success) throw new InvalidConditionAnswer();
  const patch = parsed.data;
  if (Object.keys(patch).length !== fields.length || fields.some(k => !allowed[k].includes(patch[k])))
    throw new InvalidConditionAnswer("Unexpected review");
  return patch;
}

export function inspectConditions(t: Turn, first: ConditionAnswers, threshold: number, patch: Choices = {}) {
  const values: Choices = Object.fromEntries(Object.entries(first).map(([k, v]) => [k, v.choice]));
  Object.assign(values, patch);
  const selected = purpose.parse(values.purpose);
  const { conflicts, time, missing } = evidence(t);
  const requested: string[] = [];
  let reason: Trace["reason"] = "accept";
  function check(key: string, conflict: boolean) {
    const score = first[key].confidence;
    const issue = conflict ? "conflict" : Object.hasOwn(patch, key) ? null : score == null ? "missingConfidence" :
      score < threshold ? "low" : score === threshold ? "boundary" : null;
    if (!issue) return;
    if (reason === "accept" || issue === "conflict") reason = issue;
    requested.push(key);
  }
  check("purpose", t.options ? selected !== (t.purpose ?? purposeForTurn(t)) :
    conflicts("purpose", { purpose: selected, time: time.kind, aggregation: "unspecified" }));
  const changes: ConditionChange[] = [];
  for (const spec of t.conditions ?? []) {
    const key = "op_" + spec.field;
    const op = values[key] as ConditionChange["op"];
    check(key, op !== spec.op);
    const valueKey = "value_" + spec.field;
    if (op !== "SET") {
      // Review a missing dependent ID in the same call when a correction
      // to SET would need it. Never review a low score just for an unused ID.
      if (spec.op === "SET" && values[valueKey] === "unavailable") check(valueKey, true);
      changes.push({ field: spec.field, op });
      continue;
    }
    const id = values[valueKey];
    const contradicted = spec.field === "metric" && spec.candidates.length > 1 &&
      id !== metricAlternatives(t.text)?.candidates[0].id;
    if (spec.candidates.length) check(valueKey, id === "unavailable" || contradicted);
    changes.push({ field: spec.field, op, id });
  }
  if (t.options && values.completion !== "unavailable") check("completion", false);
  const applied = applyConditions(t, changes);
  const incomplete = (!t.options && missing) || t.conditions!.some(s => s.op === "UNKNOWN");
  return { changes, selected, requested, reason, applied, incomplete,
    completion: t.options?.find(v => v === values.completion) };
}

// Model-assisted and local routing share this closed decision contract.
type Reply = z.infer<typeof response>;
type Provider = "fixed" | "decisions";
export function conditionAsk(t: Turn, provider: Provider, key?: string): Reply {
  const field = key?.endsWith("_time") ? "time" : key?.endsWith("_metric") ? "aggregation" : "purpose";
  return { version: 2, provider, choice: "clarify", need: "clarify", clarifyField: field,
    purpose: t.need === "clarify" ? t.purpose ?? purposeForTurn(t) : "clarify" };
}

export function missingCondition(t: Turn) {
  return (t.need === "clarify" && !t.options) || t.conditions!.some(s => s.op === "UNKNOWN");
}

export function conditionReply(t: Turn, provider: Provider, check: ReturnType<typeof inspectConditions>,
  trace?: Trace): Reply {
  if (check.requested.length || !check.applied || check.completion === "unavailable") {
    if (trace) trace.reason = "unresolved";
    return conditionAsk(t, provider, check.requested[0]);
  }
  const conditions = check.changes;
  if (check.completion) {
    return { version: 2, provider, choice: "clarify", purpose: check.selected, need: "clarify",
      completion: check.completion, conditions };
  }
  const selected = resolvePurpose(t, check.selected);
  if (selected.need === "clarify") return conditionAsk(t, provider);
  if (trace && selected.need === "direct" && check.selected === "read.value")
    trace.finalOperation = check.applied.metric === "hour" ? "lookup" : check.applied.metric;
  const choice = selected.need === "direct" ? selected.purpose === "read.series"
    ? "chart" : decision.parse(selected.candidate.view) : "analysis";
  return { version: 2, provider, choice, purpose: selected.purpose, need: selected.need, conditions };
}

// The extraction model has already chosen the user's purpose and evidence.
// Only locally validated choices and the deterministic tool remain.
export function localConditionReply(t: Turn): Reply {
  if (!t.conditions) throw Error("Missing condition extraction");
  const finish = (reply: Reply): Reply => {
    if (reply.completion) return reply;
    const selected = resolvePurpose(t, reply.purpose!);
    return reconcile(selected, reply.choice) === "analysis"
      ? { ...reply, agent: "fixed", tool: expectedTool(selected) } : reply;
  };
  if (missingCondition(t)) return finish(conditionAsk(t, "decisions"));
  const check = inspectConditions(t, parseConditionAnswers(t, fixedConditionAnswers(t, 1)), 0);
  if (check.incomplete) return finish(conditionAsk(t, "decisions", "op_time"));
  return finish(conditionReply(t, "decisions", check));
}
