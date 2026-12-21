import { expect, it } from "vitest";
import { landFish } from "../../../apps/web/src/conversation/Fishing.js";

it.each([
  [0, "コズクラ", 18],
  [10, "フクラギ", 47],
  [20, "ガンド", 65],
  [36, "ブリ", 80],
  [120, "ブリ", 94],
])("uses the elapsed time of this question for a %is catch", (seconds, name, length) => {
  const start = 123_456;
  expect(landFish(start, start + seconds * 1000)).toMatchObject({ name, length });
});
