import { expect, it } from "vitest";
// @ts-expect-error Standalone evaluation data generator.
import { dialogues, hash } from "../tools/conversation-eval/dialogue/dataset.mjs";

it("freezes 100 independent conversations with stratified splits and unique steps", () => {
  expect(hash).toBe("35ad604b6a6757ba1f0d5128788ed0a206eafc4f5b7cb92be76dd6b04031c0a5");
  const groups = new Map<string, string[]>(), ids = new Set<string>();
  let spoken = 0;
  for (const d of dialogues()) {
    groups.set(d.category, [...(groups.get(d.category) ?? []), d.split]);
    let state = d.initial;
    for (const t of d.turns) {
      ids.add(t.id);
      if (t.input.type === "say") spoken++;
      if (t.expected.action === "clarify") expect(t.expected.state).toEqual(state);
      if (d.id === "why-01" && t.id === "why-01-03")
        expect(t.expected).toMatchObject({ action: "explain", values: [2495, 1422],
          value: -1073, percent: -43, qualified: true });
      state = t.expected.state;
    }
  }
  expect(groups.size).toBe(10);
  for (const splits of groups.values()) expect(splits).toEqual(["dev", "dev", ...Array(8).fill("holdout")]);
  expect(ids.size).toBe(552);
  expect(spoken).toBe(541);
});
