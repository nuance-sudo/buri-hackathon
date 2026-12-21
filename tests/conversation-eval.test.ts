import { describe, expect, it } from "vitest";
import { examples, type Example } from "../tools/conversation-eval/cases.js";
import { budget, digest, matchingLock, score, validate, type Observation } from "../tools/conversation-eval/score.js";

const holdout = examples.filter(row => row.split === "holdout");
const observation = (row: Example): Observation => ({
  id: row.id, first: row.intent, confidence: .95, final: row.intent, answer: row.expected,
  calls: { decide: 1, review: 0, analyze: 0 }, durationMs: 5, reservedJPY: .25,
});

describe("Japanese conversation evaluation (synthetic, no provider)", () => {
  it("keeps paraphrases and development questions out of the opposite split", () => {
    validate(examples);
    expect(examples).toHaveLength(150);
    expect(holdout).toHaveLength(100);
    expect(examples.every(x => x.history.length > 0 && x.text.length > 0)).toBe(true);
    expect(new Set(holdout.map(x => x.intent))).toEqual(new Set(["read.value", "read.series", "compare.difference",
      "compare.rate", "rank.order", "derive.proportion", "explain.result", "clarify"]));
    expect(() => validate(examples, [holdout[0].text + " ？"])).toThrow("duplicate");
    expect(() => validate([examples[0], { ...examples[1], split: "holdout" }])).toThrow("leakage");
    expect(() => validate([examples[0], { ...examples[1], text: examples[0].text }])).toThrow("duplicate");
  });

  it("requires strictly more than 90%, preserving refusals and missing responses in the denominator", () => {
    const records = holdout.map(observation);
    for (const r of records.slice(90)) { delete r.first; delete r.confidence; delete r.answer; }
    const report = score("C", holdout, records, .8, true);
    expect(report.initial).toEqual({ correct: 90, total: 100, rate: .9 });
    expect(report.goalAchieved).toBe(false);
    expect(report.confidenceBands.missing.total).toBe(10);
    records[90] = observation(holdout[90]);
    expect(score("C", holdout, records, .8, true).goalAchieved).toBe(true);
    expect(score("C", holdout, records, .8, false).goalAchieved).toBeNull();
    expect(score("A", holdout, records, .8, true).initial).toBeNull();
    expect(score("C", holdout, records.slice(0, 80), .8, true)).toMatchObject({ skipped: 20, goalAchieved: null });
    records[90].local = true;
    expect(score("C", holdout, records, .8, true).initial).toMatchObject({ correct: 90, total: 99 });
    expect(() => score("A", holdout, records.reverse(), .8, true)).toThrow("case mismatch");
  });

  it("reports both repairs and regressions separately from first-pass quality", () => {
    const rows = holdout.slice(0, 4);
    const records = rows.map(observation);
    for (const r of records) r.calls.review++;
    for (const r of records.slice(0, 3)) r.first = "read.value";
    records[3].final = "read.value";
    const stats = score("C", rows, records, .8, true);
    expect(stats).toMatchObject({ corrected: 3, degraded: 1, highConfidenceErrors: 3,
      initial: { correct: 1, total: 4 }, reviewed: { correct: 4 }, task: { correct: 3 } });
    expect(stats.confusion["derive.proportion"]["read.value"]).toBe(3);
    expect(stats.failureIds.initial).toEqual(rows.slice(0, 3).map(row => row.id));
  });

  it("distinguishes wrong units, unnecessary questions, correct clarification, and a wrong map update", () => {
    const rows = [holdout[0], holdout[1], holdout.find(x => x.expected.clarify === "attribute")!, holdout[2]];
    const records = rows.map(observation);
    records[0].answer = { ...rows[0].expected, unit: "個" };
    records[1].answer = { ...rows[2].expected, conditions: rows[1].base };
    records[3].answer = { ...rows[3].expected, conditions: { ...rows[3].base, hour: 17 } };
    const stats = score("B", rows, records, .8, true);
    expect(stats.task).toMatchObject({ correct: 1, total: 4 });
    expect(stats.failureIds).toMatchObject({ wrongMap: [rows[3].id], unexpectedClarification: [rows[1].id] });
  });

  it("accounts for failed attempts and computes the median and nearest-rank p95", () => {
    const records = holdout.slice(0, 20).map((row, i) => ({ ...observation(row), durationMs: i + 1 }));
    delete records[19].answer;
    expect(score("C", holdout, records, .8, true)).toMatchObject({
      medianMs: 10.5, p95Ms: 19, reservedJPY: 5, calls: { decide: 20 }, skipped: 80,
    });
  });

  it("never authorizes an attempt above the budget or an altered evaluation manifest", () => {
    const prices = { decide: .1, review: .3, analyze: .2 };
    expect(() => budget(NaN, prices)).toThrow();
    expect(() => budget(1, { ...prices, analyze: 0 })).toThrow();
    const meter = budget(.3, prices);
    expect(meter.reserve("decide")).toBe(true);
    expect(meter.reserve("review")).toBe(false);
    expect(meter.reserve("analyze")).toBe(true);
    expect(meter.usedJPY).toBe(.3);
    const manifest = { threshold: .8, dataset: digest(holdout), ids: holdout.map(x => x.id) };
    const lock = { mode: "freeze", manifest, hash: digest(manifest) };
    expect(matchingLock(lock, manifest)).toBe(true);
    for (const changed of [{ threshold: .9 }, { dataset: digest(examples) }, { ids: [...manifest.ids].reverse() }])
      expect(matchingLock(lock, { ...manifest, ...changed })).toBe(false);
    expect(matchingLock({ ...lock, manifest: {} }, manifest)).toBe(false);
  });
});
