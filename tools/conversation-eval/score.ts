import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Answer, Example } from "./cases.js";
import { conditionFields, conditionLabel, conditionValues, type ConditionField, type ConditionOp } from "./condition-labels.js";

export type Arm = "A" | "B" | "C" | "baseline" | "conditions";
type Choice = { field: ConditionField; op: ConditionOp; value?: string };
export interface Observation {
  id: string;
  // Record only validated choices, never the question, history, model payload or error message.
  first?: string;
  confidence?: number | null;
  final?: string;
  reason?: string;
  local?: boolean;
  answer?: Answer;
  calls: { decide: number; review: number; analyze: number; resolve?: number };
  // The optional purpose-only score never participates in the application route.
  probe?: { calls: number; simulated: number; reservedJPY: number };
  choices?: Choice[];
  filled?: boolean;
  simulated?: Observation["calls"];
  durationMs: number;
  reservedJPY: number;
}

export const digest = (data: unknown) => createHash("sha256").update(JSON.stringify(data)).digest("hex");

export function matchingLock(lock: { mode: string; hash: string; manifest: unknown }, manifest: unknown) {
  return lock.mode === "freeze" && lock.hash === digest(lock.manifest) && lock.hash === digest(manifest);
}

export function validate(rows: Example[], excluded: string[] = []) {
  const key = (s: string) => s.normalize("NFKC").replace(/[\s?。!]/g, "");
  const ids = new Set<string>(), questions = new Set(excluded.map(key)), groups = new Map<string, string>();
  for (const row of rows) {
    const q = key(row.text);
    if (ids.has(row.id) || questions.has(q)) throw Error("duplicate ID or question: " + row.id);
    if (groups.has(row.group) && groups.get(row.group) !== row.split) throw Error("scenario leakage: " + row.group);
    ids.add(row.id);
    questions.add(q);
    groups.set(row.group, row.split);
  }
}

// Charge every attempt, including failed calls. Monetary amounts are conservative
// upper bounds supplied for this approved run. They are not provider billing data.
export function budget(limit: number, prices: Omit<Observation["calls"], "resolve">) {
  const micros = (n: number) => Math.ceil(n * 1e6);
  if (![limit, ...Object.values(prices)].every(n => n > 0 && Number.isSafeInteger(micros(n))))
    throw Error("positive finite budget and call ceilings required");
  let used = 0;
  return {
    reserve(kind: keyof typeof prices) {
      const next = used + micros(prices[kind]);
      if (next > Math.floor(limit * 1e6)) return false;
      used = next;
      return true;
    },
    get usedJPY() { return used / 1e6; },
  };
}

const fraction = (correct: number, total: number) => ({ correct, total, rate: total ? correct / total : null });
function increment(table: Record<string, number>, key: string) { table[key] = (table[key] || 0) + 1; }

export function score(arm: Arm, cases: Example[], results: Observation[], threshold: number, live: boolean,
  labels = { conditionLabel, conditionValues }) {
  if (results.some((r, i) => r.id !== cases[i]?.id)) throw Error("case mismatch");
  const initial: Record<string, Record<string, number>> = {};
  const groups: Record<string, { correct: number; total: number }> = {};
  const bands: Record<string, { correct: number; total: number; wrongMap: number }> = {};
  const categories = new Map<string, { correct: number; eligible: number; success: number; total: number }>();
  for (const { category } of cases) {
    if (category && !categories.has(category)) {
      categories.set(category, { correct: 0, eligible: 0, success: 0, total: 0 });
    }
  }
  const failureIds: Record<string, string[]> = {};
  const coarse: Record<string, Record<string, number>> = {};
  const comparison = arm === "baseline" || arm === "conditions";
  const calls: Observation["calls"] = { decide: 0, review: 0, analyze: 0, ...(comparison && { resolve: 0 }) };
  let correct = 0, eligible = 0, success = 0, corrected = 0, degraded = 0, highConfidenceErrors = 0;
  let reviewed = 0, remote = 0;
  const fail = (k: string, id: string) => (failureIds[k] ??= []).push(id);
  const category = (x: Answer) => x.clarify ? "clarify" : ["rate", "multiply", "explain", "best"].includes(x.operation ?? "") ||
    x.conditions.pair ? "analysis" : "direct";
  for (const [i, r] of results.entries()) {
    const { id, expected, group, intent, category: topic } = cases[i];
    const topicCounts = topic ? categories.get(topic) : undefined;
    const a = r.answer;
    for (const key of ["decide", "review", "analyze"] as const) calls[key] += r.calls[key];
    if (comparison) calls.resolve! += r.calls.resolve ?? 0;
    const wrongMap = Boolean(a && !isDeepStrictEqual(a.conditions, expected.conditions) &&
      !isDeepStrictEqual(a.conditions, cases[i].base));
    if (wrongMap) fail("wrongMap", id);
    if (!expected.clarify && a?.clarify) fail("unexpectedClarification", id);
    const rightIntent = arm === "A" || !!expected.clarify || r.final === intent;
    const passed = rightIntent && isDeepStrictEqual(expected, a);
    if (passed) success++;
    else fail("task", id);
    if (topicCounts) {
      topicCounts.total++;
      if (passed) topicCounts.success++;
    }
    increment(coarse[category(expected)] ??= {}, a ? category(a) : "failure");
    // In the paired trial, local answers and direct Nova completions get a
    // separate Decisions observation. A refused/timed out probe is still a miss.
    if (r.local && !comparison) continue;
    remote++;
    if (arm === "A") continue; // The old, broad component choice has no purpose label.
    eligible++;
    const hit = r.first === intent;
    if (topicCounts) {
      topicCounts.eligible++;
      if (hit) topicCounts.correct++;
    }
    const g = groups[group] ??= { correct: 0, total: 0 };
    g.total++;
    const band = r.confidence == null ? "missing" : (Math.min(9, Math.floor(10 * r.confidence)) / 10).toFixed(1);
    const bin = bands[band] ??= { correct: 0, total: 0, wrongMap: 0 };
    bin.total++;
    if (wrongMap) bin.wrongMap++;
    increment(initial[intent] ??= {}, r.first ?? "failure");
    if (hit) { correct++; g.correct++; bin.correct++; }
    else {
      fail("initial", id);
      if (r.confidence != null && r.confidence > threshold) { highConfidenceErrors++; fail("confident", id); }
    }
    if (r.calls.review || (!live && r.simulated?.review)) {
      reviewed++;
      if (!hit && r.final === intent) corrected++;
      if (hit && r.final !== intent) degraded++;
    }
  }
  const durations = results.map(r => r.durationMs).sort((a, b) => a - b);
  const n = durations.length;
  const reservedJPY = results.reduce((s, r) => s + r.reservedJPY, 0);
  const complete = n === cases.length;
  const observed = !comparison || results.every(r => r.calls.decide + (r.probe?.calls ?? 0) === 1);
  const groupScores = Object.values(groups).map(g => g.correct / g.total);
  const intentScores = Object.fromEntries(Object.entries(initial).map(([intent, counts]) =>
    [intent, fraction(counts[intent] ?? 0, Object.values(counts).reduce((sum, n) => sum + n, 0))]));
  const categoryScores = Object.fromEntries([...categories].map(([name, counts]) => [name, {
    initial: arm === "A" ? null : fraction(counts.correct, counts.eligible),
    task: fraction(counts.success, counts.total),
  }]));
  return {
    complete, skipped: cases.length - n,
    initial: arm === "A" ? null : fraction(correct, eligible),
    goalAchieved: live && complete && observed && cases.every(c => c.split === "holdout") && eligible === 100 ? correct / eligible > .9 : null,
    groupMean: groupScores.length ? groupScores.reduce((a, b) => a + b) / groupScores.length : null,
    task: fraction(success, n), reviewed: fraction(reviewed, remote), corrected, degraded, highConfidenceErrors,
    confusion: initial, intentScores, categoryScores, taskCategories: coarse, confidenceBands: bands, failureIds, calls,
    medianMs: n ? (durations[Math.floor((n - 1) / 2)] + durations[Math.floor(n / 2)]) / 2 : null,
    p95Ms: n ? durations[Math.ceil(n * .95) - 1] : null,
    ...(comparison && conditionScores(arm, cases, results, fail, labels)),
    reservedJPY, ceilingPer1000JPY: n ? reservedJPY * 1000 / n : null,
  };
}

// Score the committed map in both arms. Only the new protocol emits explicit
// operations. Inferring them from a state diff would confuse KEEP and SET.
function conditionScores(arm: "baseline" | "conditions", rows: Example[], records: Observation[],
  fail: (key: string, id: string) => void, labels: { conditionLabel: typeof conditionLabel; conditionValues: typeof conditionValues }) {
  const occurrence = (count: number, total: number) => ({ count, total, rate: total ? count / total : null });
  const fields = () => Object.fromEntries(conditionFields.map(k => [k, { hits: 0, total: 0 }]));
  const counts = (table: ReturnType<typeof fields>) =>
    Object.fromEntries(conditionFields.map(k => [k, fraction(table[k].hits, table[k].total)]));
  const operation = fields(), value = fields();
  let exact = 0, extraction = 0, asks = 0, required = 0, unchanged = 0, fills = 0, wrong = 0;
  const simulated = { decide: 0, resolve: 0, review: 0, analyze: 0 };
  const probe = { calls: 0, simulated: 0, reservedJPY: 0 };
  for (const [i, r] of records.entries()) {
    const { id, base, expected } = rows[i];
    const answer = r.answer;
    const matched = isDeepStrictEqual(answer?.conditions, expected.conditions);
    if (matched) exact++;
    else fail("conditions", id);
    if (answer?.clarify) asks++;
    if (expected.clarify) {
      required++;
      if (answer?.clarify && isDeepStrictEqual(answer.conditions, base)) unchanged++;
      else fail("unchangedOnAsk", id);
    }
    if (r.filled) {
      fills++;
      if (expected.clarify || !matched || answer?.operation !== expected.operation) {
        wrong++;
        fail("wrongFill", id);
      }
    }
    for (const key of ["decide", "resolve", "review", "analyze"] as const)
      simulated[key] += r.simulated?.[key] ?? 0;
    if (r.probe) {
      probe.calls += r.probe.calls;
      probe.simulated += r.probe.simulated;
      probe.reservedJPY += r.probe.reservedJPY;
    }
    if (arm !== "conditions") continue;
    const ops = labels.conditionLabel(id), values = labels.conditionValues(id);
    let all = true;
    for (const field of conditionFields) {
      const selected = r.choices?.find(x => x.field === field);
      const op = r.choices && (selected?.op ?? "KEEP");
      operation[field].total++;
      if (op === ops[field]) operation[field].hits++;
      else { fail("op_" + field, id); all = false; }
      if (ops[field] !== "SET") continue;
      value[field].total++;
      if (op === "SET" && selected?.value === values[field]) value[field].hits++;
      else { fail("value_" + field, id); all = false; }
    }
    if (all) extraction++;
  }
  return {
    operation: arm === "conditions" ? counts(operation) : null,
    value: arm === "conditions" ? counts(value) : null,
    extraction: arm === "conditions" ? fraction(extraction, records.length) : null,
    exact: fraction(exact, records.length),
    wrongFill: occurrence(wrong, fills),
    unchangedOnAsk: fraction(unchanged, required),
    clarifications: occurrence(asks, records.length),
    simulated, probe,
  };
}
