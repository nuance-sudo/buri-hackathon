import { describe, expect, it } from "vitest";
import { calibration } from "../tools/conversation-eval/calibration.js";
import { conditionFields, conditionLabel as oldLabel, conditionValues as oldValues } from "../tools/conversation-eval/condition-labels.js";
import { examples, version, labels, conditionValues, spans, validateV3 } from "../tools/conversation-eval/v3.js";

describe("independent #152 evaluation data", () => {
  it("preserves the 50 calibration questions and their operand labels", () => {
    expect(version).toBe("kanburi-ja-3");
    expect(examples.filter(row => row.split === "calibration")).toEqual(
      calibration.map(row => ({ ...row, split: "calibration" })));
    for (const { id } of calibration) {
      expect(labels(id)).toEqual(oldLabel(id));
      expect(conditionValues(id)).toEqual(oldValues(id));
    }
  });

  it("contains a fresh 100-question holdout with the same topic allocation and independent labels", () => {
    expect(() => validateV3()).not.toThrow();
    const final = examples.filter(row => row.split === "holdout");
    expect(final).toHaveLength(100);
    for (const row of final) {
      expect(Object.keys(labels(row.id))).toEqual(conditionFields);
      // Every explicitly requested operand has a label and a non-empty span.
      for (const field of conditionFields) {
        for (const [start, end] of spans(row.id)[field] ?? []) {
          expect(start).toBeGreaterThanOrEqual(0);
          expect(end).toBeLessThanOrEqual(row.text.length);
          expect(row.text.slice(start, end)).not.toBe("");
        }
      }
    }
  });

  it("marks the effective mention after correction and explicit removal of a condition", () => {
    const id = "v3-clock-correction-1";
    const row = examples.find(row => row.id === id)!;
    const [start, end] = spans(id).time![0];
    expect(row.text.slice(start, end)).toBe("13時台");
    expect(conditionValues(id).time).toBe("h13");
    const keepId = "cal-forecast-morning-3";
    expect(labels(keepId).time).toBe("KEEP");
    const [keepStart, keepEnd] = spans(keepId).time![0];
    expect(examples.find(row => row.id === keepId)!.text.slice(keepStart, keepEnd)).toBe("時刻は変えずに");
    expect(conditionValues(keepId).time).toBeUndefined();
    expect(labels("v3-clear-time-1").time).toBe("CLEAR");
    expect(conditionValues("v3-clear-time-1").time).toBeUndefined();
    expect(labels("v3-end-unknown-1").time).toBe("UNKNOWN");
    expect(labels("v3-missing-choice-1")).toEqual(Object.fromEntries(conditionFields.map(field => [field, "KEEP"])));
    expect(() => labels("absent")).toThrow();
  });
});
