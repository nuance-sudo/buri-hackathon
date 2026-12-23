import { describe, expect, it } from "vitest";
import { examples, version } from "../tools/conversation-eval/cases.js";
import { digest } from "../tools/conversation-eval/score.js";
import {
  conditionFields, conditionIds, conditionLabel, conditionValues,
} from "../tools/conversation-eval/condition-labels.js";

describe("hand-labelled condition choices for kanburi-ja-2", () => {
  it("covers exactly the current calibration and holdout IDs and rejects missing rows", () => {
    expect(version).toBe("kanburi-ja-2");
    expect(conditionIds).toEqual(examples.map(row => row.id));
    expect(conditionIds).toHaveLength(150);
    // Reordering paraphrases preserves their generated IDs but can swap KEEP
    // with SET. Recheck the annotations before accepting a new input digest.
    expect(digest(examples.map(({ id, text, base, history }) => ({ id, text, base, history }))))
      .toBe("139a16ea33c06c85c71c8edcaed44ffcfacccaf8e586bbb938dc0f516e8669b1");
    expect(() => conditionLabel("unexpected")).toThrow("Missing condition annotation");
    expect(() => conditionValues("constructor")).toThrow("Missing condition annotation");
  });

  it("assigns an operation to each field and a value to SET alone", () => {
    const seen = new Set<string>();
    for (const id of conditionIds) {
      const operations = conditionLabel(id);
      const values = conditionValues(id);
      expect(Object.keys(operations), id).toEqual(conditionFields);
      expect(Object.keys(values).sort(), id).toEqual(conditionFields.filter(field => operations[field] === "SET").sort());
      for (const field of conditionFields) seen.add(operations[field]);
    }
    expect(seen).toEqual(new Set(["KEEP", "SET", "CLEAR", "UNKNOWN"]));
  });

  it("distinguishes explicit restatements, omitted fields, and removal of a filter", () => {
    expect(conditionLabel("cal-cic-1").time).toBe("KEEP");
    expect(conditionLabel("cal-cic-3").time).toBe("SET");
    expect(conditionLabel("revoke-age-1").age).toBe("CLEAR");
    expect(conditionLabel("unfinished-window-1")).toMatchObject({ time: "UNKNOWN", metric: "SET" });
  });

  it("keeps operands independent from an uncommitted reply and computed outputs", () => {
    expect(conditionValues("unsupported-band-1").forecast).toBe("true");
    expect(conditionValues("peak-across-gap-1")).toEqual({ metric: "peak" });
    expect(conditionValues("street-stall-1")).toEqual({});
    expect(conditionValues("handouts-2").ratio).toBe("5");
  });

  it("matches explicit, committed operands to the existing answer labels", () => {
    for (const { id, expected } of examples) {
      if (expected.clarify) continue;
      const c = expected.conditions;
      const { ratio, ...values } = conditionValues(id);
      if (ratio !== undefined) expect(expected.operation, id).toBe("multiply");
      const time = c.pair ? "pair:" + c.pair.join(",") : c.range ? "range:" + c.range.join("-") : "h" + c.hour;
      expect({
        place: c.site, date: c.day, time, age: String(c.age), forecast: String(c.forecast),
        baseline: c.pair ? "pair" : c.baseline, metric: c.metric,
      }, id).toMatchObject(values);
    }
  });
});
