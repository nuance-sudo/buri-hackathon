import { createHash } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import type { Answer, Example } from "./cases.js";

export type Arm = "A" | "B" | "C";
export interface Observation {
  id: string;
  // Record only validated choices, never the question, history, model payload or error message.
  first?: string;
  confidence?: number | null;
  final?: string;
  reason?: string;
  local?: boolean;
  answer?: Answer;
  calls: { decide: number; review: number; analyze: number };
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
export function budget(limit: number, prices: Observation["calls"]) {
  const micros = (n: number) => Math.ceil(n * 1e6);
  if (![limit, ...Object.values(prices)].every(n => n > 0 && Number.isSafeInteger(micros(n))))
    throw Error("positive finite budget and call ceilings required");
  let used = 0;
  return {
    reserve(kind: keyof Observation["calls"]) {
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

export function score(arm: Arm, cases: Example[], results: Observation[], threshold: number, live: boolean) {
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
  const calls = { decide: 0, review: 0, analyze: 0 };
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
    if (r.local) continue;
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
    goalAchieved: live && complete && cases.every(c => c.split === "holdout") && eligible === 100 ? correct / eligible > .9 : null,
    groupMean: groupScores.length ? groupScores.reduce((a, b) => a + b) / groupScores.length : null,
    task: fraction(success, n), reviewed: fraction(reviewed, remote), corrected, degraded, highConfidenceErrors,
    confusion: initial, intentScores, categoryScores, taskCategories: coarse, confidenceBands: bands, failureIds, calls,
    medianMs: n ? (durations[Math.floor((n - 1) / 2)] + durations[Math.floor(n / 2)]) / 2 : null,
    p95Ms: n ? durations[Math.ceil(n * .95) - 1] : null,
    reservedJPY, ceilingPer1000JPY: n ? reservedJPY * 1000 / n : null,
  };
}
