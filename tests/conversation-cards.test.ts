import { expect, it } from "vitest";
import { clarificationChoices, readPercentage } from "../apps/web/src/conversation/answer-controls.js";

const task = { date: "2026-06-13", from: 12, to: 14 };

it("U20 accepts valid zero and decimals and never interprets an incomplete ratio as zero", () => {
  expect(["0", "５", " ２．５ ", ".5", "100"].map(readPercentage)).toEqual([0, 5, 2.5, 0.5, 100]);
  for (const input of ["", " ", "-1", "101", "100.01", "1e1", "5%", "NaN", "abc", "Infinity"]) {
    expect(readPercentage(input)).toBeNull();
  }
});

it("U17 offers only inclusive, available hours consistent with the pending boundary", () => {
  const end = clarificationChoices({ task, clarify: "end" });
  expect(end[0]).toEqual([12, "12時台"]);
  expect(end.at(-1)).toEqual([23, "23時台"]);
  const start = clarificationChoices({ task, clarify: "start" });
  expect(start[0]).toEqual([5, "5時台"]);
  expect(start.at(-1)).toEqual([14, "14時台"]);
  const earlier = { ...task, date: "2024-03-31" };
  expect(clarificationChoices({ task: earlier, clarify: "start" })[0]).toEqual([0, "0時台"]);
  expect(clarificationChoices({ task, clarify: "hour", pendingSlots: [12, 4, 14] }))
    .toEqual([[12, "12時台"], [14, "14時台"]]);
});

it("U02/U03 offers only registered, local resolutions for a pending purpose", () => {
  expect(clarificationChoices({ task, clarify: "intent" }).map(([token]) => token)).toEqual(["share", "rate"]);
  expect(clarificationChoices({ task, clarify: "unregistered" })).toEqual([]);
});
