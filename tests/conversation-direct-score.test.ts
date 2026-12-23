import { describe, expect, it } from "vitest";
import { conditionFields } from "../tools/conversation-eval/condition-labels.js";
import { examples, spans } from "../tools/conversation-eval/v3.js";
// @ts-expect-error Evaluation-only JS.
import { directScore } from "../tools/conversation-eval/direct-score.mjs";

const rows = examples.filter(row => row.split === "calibration");
const choice = (value: string) => ({ choice: value, confidence: .5 });

function completeRecords() {
  return rows.map(row => {
    const words = spans(row.id);
    const coverage = conditionFields.flatMap(field => {
      const positions = words[field];
      return positions?.length ? [{ field, id: `T${positions[0][0]}_${positions.at(-1)![1]}` }] : [];
    });
    return {
      id: row.id,
      answer: row.expected,
      firstFields: Object.fromEntries(conditionFields.map(field =>
        ["span_" + field, choice(coverage.find(c => c.field === field)?.id ?? "none")])),
      candidates: [...new Set(coverage.map(c => c.id))],
      coverage,
      sentenceCount: 1,
      requests: [{ bytes: 20, questions: 9, maxChoices: coverage.length + 2, blocked: undefined as string | undefined }],
      calls: { decide: 1 },
      failure: undefined as string | undefined,
    };
  });
}

const summary = {
  complete: true,
  task: { correct: 50, total: 50 },
  unchangedOnAsk: { correct: 4, total: 4 },
  failureIds: {} as Record<string, string[]>,
};

describe("direct span evaluation", () => {
  it("scores all 60 specified and 340 omitted conditions and tracks request sizes", () => {
    const records = completeRecords();
    records[1].sentenceCount = 2;
    const result = directScore(rows, records, summary, true);
    expect(result.mentions).toEqual({
      specified: { total: 60, selected: 60, missed: 0, exact: 60, unavailable: 0, invalid: 0, missing: 0 },
      omitted: { total: 340, none: 340, falsePositive: 0, unavailable: 0, invalid: 0, missing: 0 },
    });
    expect(result.sentences.single).toEqual({ correct: 49, total: 49, observed: 49, rate: 1 });
    expect(result.sentences.multiple).toEqual({ correct: 1, total: 1, observed: 1, rate: 1 });
    expect(result.requests).toMatchObject({ total: 50, bytes: 1000, maxBytes: 20, maxQuestions: 9, blocked: [] });
    expect(result.meetsCriteria).toBe(true);
    expect(directScore(rows, records, summary).meetsCriteria).toBeNull();
  });

  it("distinguishes a missed mention, false positive, unavailable, missing, and invalid choice", () => {
    const records = completeRecords();
    const record = records[0];
    expect(record.coverage.map(c => c.field)).toEqual(["place"]);
    record.firstFields.span_place = choice("none");
    record.firstFields.span_time = choice(record.coverage[0].id);
    record.firstFields.span_date = choice("unavailable");
    delete record.firstFields.span_ratio;
    Object.assign(record, { invalidFields: ["span_ratio"] });
    delete record.firstFields.span_age;
    record.requests[0].blocked = "choiceLimit";
    record.failure = "invalidAnswer";
    const result = directScore(rows, records, summary, true);
    expect(result.mentions.specified).toMatchObject({ total: 60, selected: 59, missed: 1, exact: 59 });
    expect(result.mentions.omitted).toMatchObject({
      total: 340, none: 336, falsePositive: 1, unavailable: 1, invalid: 1, missing: 1,
    });
    expect(result.invalidAnswerIds).toEqual([record.id]);
    expect(result.missingSpanIds).toEqual([record.id]);
    expect(result.requests.blocked).toEqual([{ id: record.id, reason: "choiceLimit" }]);
    expect(result.meetsCriteria).toBeNull();
  });

  it("fails the improvement criterion for a wrong answer returned on the original map", () => {
    const records = completeRecords();
    const row = rows[0];
    records[0].answer = { ...row.expected, conditions: row.base };
    records[0].sentenceCount = 2;
    const result = directScore(rows, records, {
      ...summary, task: { correct: 49, total: 50 }, failureIds: { task: [row.id], conditions: [row.id] },
    }, true);
    expect(result.unchangedWrongAnswerIds).toEqual([row.id]);
    expect(result.sentences.multiple).toMatchObject({ correct: 0, total: 1 });
    expect(result.criteria.wrongMap).toBe(true);
    expect(result.meetsCriteria).toBe(false);
  });

  it("keeps skipped utterances in the denominator and withholds the improvement verdict", () => {
    const records = completeRecords().slice(0, 49);
    const result = directScore(rows, records, { ...summary, complete: false, task: { correct: 49, total: 49 } }, true, spans);
    expect(result.missingIds).toEqual([rows[49].id]);
    expect(result.mentions.specified.total).toBe(60);
    expect(result.mentions.omitted.total).toBe(340);
    expect(result.mentions.specified.missing + result.mentions.omitted.missing).toBe(8);
    expect(result.sentences.single.total + result.sentences.multiple.total).toBe(50);
    expect(result.sentences.single.correct + result.sentences.multiple.correct).toBe(49);
    expect(result.meetsCriteria).toBeNull();
  });
});
