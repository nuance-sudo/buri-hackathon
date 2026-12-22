import { describe, expect, it } from "vitest";
import { examples as currentExamples, version, type Example } from "../tools/conversation-eval/cases.js";
import { examples } from "../tools/conversation-eval/cases-v1.js";
import { budget, digest, matchingLock, score, validate, type Observation } from "../tools/conversation-eval/score.js";

const holdout = examples.filter(row => row.split === "holdout");
const observation = (row: Example): Observation => ({
  id: row.id, first: row.intent, confidence: .95, final: row.intent, answer: row.expected,
  calls: { decide: 1, review: 0, analyze: 0 }, durationMs: 5, reservedJPY: .25,
});

describe("Japanese conversation evaluation (synthetic, no provider)", () => {
  it("keeps paraphrases and development questions out of the opposite split", () => {
    validate(examples);
    expect(digest(examples)).toBe("d7f2f5b0ef3832ac187ae0b1b63b499dc6692ebbfb2828cd7fe100fae4b71c81");
    expect(examples).toHaveLength(150);
    expect(holdout).toHaveLength(100);
    expect(examples.every(x => x.history.length > 0 && x.text.length > 0)).toBe(true);
    expect(new Set(holdout.map(x => x.intent))).toEqual(new Set(["read.value", "read.series", "compare.difference",
      "compare.rate", "rank.order", "derive.proportion", "explain.result", "clarify"]));
    expect(() => validate(examples, [holdout[0].text + " ？"])).toThrow("duplicate");
    expect(() => validate([examples[0], { ...examples[1], split: "holdout" }])).toThrow("leakage");
    expect(() => validate([examples[0], { ...examples[1], text: examples[0].text }])).toThrow("duplicate");
  });

  it("uses a new dataset with balanced categories and isolated evaluation scenarios", () => {
    expect(version).toBe("kanburi-ja-2");
    validate(currentExamples, examples.map(row => row.text));
    expect(currentExamples).toHaveLength(150);
    const calibration = currentExamples.filter(row => row.split === "calibration");
    const final = currentExamples.filter(row => row.split === "holdout");
    expect(calibration).toHaveLength(50);
    expect(final).toHaveLength(100);
    const counts = (rows: Example[]) => {
      const totals: Record<string, number> = {};
      for (const row of rows) {
        expect(row.category).toBeTruthy();
        totals[row.category!] = (totals[row.category!] ?? 0) + 1;
      }
      return totals;
    };
    expect(counts(calibration)).toEqual({
      place: 8, time: 7, context: 10, comparison: 8, forecast: 5, chart: 5, analysis: 5, proportion: 2,
    });
    expect(counts(final)).toEqual({
      place: 15, time: 15, context: 20, comparison: 15, forecast: 10, chart: 10, analysis: 10, proportion: 5,
    });
    expect(new Set(final.map(row => row.intent))).toEqual(new Set(["read.value", "read.series", "compare.difference",
      "compare.rate", "rank.order", "derive.proportion", "explain.result", "clarify"]));
    expect(currentExamples.every(row => row.history.length > 0 && row.text.length > 0)).toBe(true);
    expect(() => validate([calibration[0], { ...final[0], group: calibration[0].group }])).toThrow("leakage");
    expect(() => validate([final[0], { ...final[1], text: final[0].text }])).toThrow("duplicate");
  });

  it("reports category-level accuracy and task success with the same denominators as the overall score", () => {
    const rows: Example[] = [
      ...holdout.slice(0, 3).map(row => ({ ...row, category: "proportion" as const })),
      ...holdout.slice(3, 5).map(row => ({ ...row, category: "context" as const })),
    ];
    const records = rows.slice(0, 4).map(observation);
    records[0].local = true;
    records[0].calls.decide = 0;
    delete records[0].first;
    delete records[1].first;
    delete records[1].answer;
    records[3].local = true;
    records[3].calls.decide = 0;
    delete records[3].first;
    delete records[3].answer;

    for (const arm of ["B", "C"] as const) {
      expect(score(arm, rows, records, .8, true)).toMatchObject({
        skipped: 1,
        initial: { correct: 1, total: 2, rate: .5 },
        task: { correct: 2, total: 4, rate: .5 },
        categoryScores: {
          proportion: { initial: { correct: 1, total: 2, rate: .5 }, task: { correct: 2, total: 3, rate: 2 / 3 } },
          context: { initial: { correct: 0, total: 0, rate: null }, task: { correct: 0, total: 1, rate: 0 } },
        },
      });
    }
    expect(score("A", rows, records, .8, true).categoryScores).toEqual({
      proportion: { initial: null, task: { correct: 2, total: 3, rate: 2 / 3 } },
      context: { initial: null, task: { correct: 0, total: 1, rate: 0 } },
    });
    expect(score("C", rows, [], .8, true).categoryScores).toEqual({
      proportion: { initial: { correct: 0, total: 0, rate: null }, task: { correct: 0, total: 0, rate: null } },
      context: { initial: { correct: 0, total: 0, rate: null }, task: { correct: 0, total: 0, rate: null } },
    });
    expect(score("C", holdout, holdout.map(observation), .8, true).categoryScores).toEqual({});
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

describe("paired condition scoring", () => {
  it("compares the map independently of requested operations and values", () => {
    const rows = ["cal-cic-3", "revoke-age-1", "unfinished-window-1"].map(id =>
      currentExamples.find(row => row.id === id)!);
    const records = rows.map(observation);
    // The same current time is explicitly repeated. The committed map alone
    // cannot reveal that the time operand was incorrectly classified as KEEP.
    records[0].choices = [{ field: "place", op: "SET", value: "13" }];
    records[1].choices = [{ field: "age", op: "CLEAR" }];
    records[2].choices = [{ field: "time", op: "UNKNOWN" }, { field: "metric", op: "SET", value: "sum" }];
    const result = score("conditions", rows, records, .8, false);
    expect(result).toMatchObject({
      operation: { place: { correct: 3, total: 3 }, time: { correct: 2, total: 3 } },
      value: { time: { correct: 0, total: 1 }, place: { correct: 0, total: 1 }, age: { total: 0 } },
      extraction: { correct: 2, total: 3 }, exact: { correct: 3, total: 3 },
      unchangedOnAsk: { correct: 1, total: 1 }, clarifications: { count: 1, total: 3 },
      failureIds: { op_time: [rows[0].id], value_place: [rows[0].id] },
    });
    records[2].answer = { ...rows[2].expected, clarify: null, conditions: { ...rows[2].base, hour: 22 } };
    records[2].filled = true;
    records[2].calls = { decide: 0, resolve: 1, review: 0, analyze: 0 };
    records[2].probe = { calls: 1, simulated: 0, reservedJPY: .2 };
    expect(score("baseline", rows, records, .8, true)).toMatchObject({
      operation: null, value: null, extraction: null,
      exact: { correct: 2, total: 3 }, wrongFill: { count: 1, total: 1 },
      unchangedOnAsk: { correct: 0, total: 1 }, failureIds: { wrongFill: [rows[2].id] },
      calls: { decide: 2, resolve: 1, review: 0, analyze: 0 }, probe: records[2].probe, reservedJPY: .75,
    });
  });

  it("counts skipped initial choices once in a separate probe and never rewards a correction", () => {
    const rows = currentExamples.filter(row => row.split === "holdout");
    const records = rows.map(observation);
    const local = records[0];
    local.local = true;
    local.calls.decide = 0;
    delete local.first;
    expect(score("conditions", rows, records, .8, true).goalAchieved).toBeNull();
    local.probe = { calls: 1, simulated: 0, reservedJPY: .1 };
    for (const r of records.slice(1, 9)) {
      r.first = "clarify";
      r.calls.review++;
      r.calls.analyze++;
    }
    expect(score("conditions", rows, records, .8, true)).toMatchObject({
      initial: { correct: 91, total: 100 }, goalAchieved: true,
      calls: { decide: 99, review: 8, resolve: 0, analyze: 8 }, probe: { calls: 1 },
      corrected: 8, task: { correct: 100, total: 100 },
    });
    expect(score("conditions", rows, records, .8, false).goalAchieved).toBeNull();
    delete records[9].first;
    expect(score("conditions", rows, records, .8, true).goalAchieved).toBe(false);
  });
});
