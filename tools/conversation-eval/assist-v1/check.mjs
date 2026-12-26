// Offline regression tests. The supplied hints are fixtures, never measurements.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { panel } from "./browser.mjs";
const cases = readFileSync(new URL("./cases.jsonl", import.meta.url), "utf8")
  .trim()
  .split("\n")
  .map(JSON.parse);
assert.equal(new Set(cases.map((c) => c.text)).size, 100);
assert.deepEqual(
  Object.values(Object.groupBy(cases, (c) => c.group)).map((g) => g.length),
  [15, 15, 15, 15, 15, 10, 10, 5],
);
await panel(async (probe) => {
  const test = (n, card, first = "none", second = "none") =>
    probe(cases[n - 1], { card, first, second });
  const locked = await test(35, "single", "10");
  assert.deepEqual(locked.displayed, [["09"]]);
  assert.deepEqual(locked.explicit, [[], []]);
  const missing = await test(61, "compare", "09", "03");
  assert.deepEqual(missing.selected, ["09", null]);
  assert.equal(missing.top[1], "03");
  const swapped = await test(61, "compare", "04");
  assert.deepEqual(swapped.explicit, [[], ["04"]]);
  const scoped = await test(63, "rank", "17");
  assert.equal(scoped.manual, false);
  const suggested = await test(48, "single", "03");
  assert.equal(suggested.top[0], "03");
  assert.deepEqual(suggested.applied, ["03"]);
  const rank = await test(77, "rank");
  assert.deepEqual(rank.cards, ["single", "rank"]);
  assert.deepEqual(rank.displayed, []);
  assert(rank.condition.askTime);
  const pair = await test(38, "compare", "05", "10");
  assert.deepEqual(pair.top, ["05", "10"]);
  assert.deepEqual(pair.applied, ["05", "10"]);
});
