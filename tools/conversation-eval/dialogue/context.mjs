// Additional development cases only. Reuse v1 synthetic observations and labels.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expected, initial } from "./dataset.mjs";

const source = readFileSync(new URL("context.txt", import.meta.url), "utf8");
export const contextHash = createHash("sha256").update(source).digest("hex");
export function contextCases() {
  const cases = [], seen = new Set();
  let category, title, index;
  for (const line of source.trim().split(/\r?\n/)) {
    if (line.startsWith("# ")) {
      [, category, title] = line.split(" ");
      index = 0;
      continue;
    }
    assert.ok(category && title);
    const id = "ctx-" + category + "-" + ++index;
    let before = initial;
    const turns = line.split("|").map((part, i) => {
      const [, label, text] = /^(\S+) (.+)$/.exec(part);
      const manual = /^!(site|hour|day)=(\d+)$/.exec(text);
      assert.ok(manual || !text.startsWith("!"), id);
      const input = manual ? { type: manual[1], value: manual[2] } : { type: "say", text };
      const gold = expected(label, before, manual);
      if (manual) {
        const patch = { site: { sites: [input.value] }, hour: { window: [+input.value], metric: "hour" },
          day: { date: "2026-12-" + input.value.padStart(2, "0") } };
        assert.deepEqual(gold.state, { ...before, ...patch[input.type] }, id);
      }
      before = gold.state;
      return { id: id + "-" + (i + 1), input, expected: gold };
    });
    const key = JSON.stringify(turns.map(t => t.input));
    assert.ok(turns.length >= 4 && !seen.has(key), id);
    seen.add(key);
    cases.push({ id, category, title, split: "context", initial, turns });
  }
  assert.equal(new Set(cases.map(d => d.id)).size, 25);
  assert.equal(cases.length, 25);
  const pairs = ["axis-1", "date-1", "scope-1", "reference-1", "manual-2"];
  const labels = id => cases.find(d => d.id === "ctx-" + id).turns.map(t => t.expected);
  pairs.forEach((id, i) => assert.deepEqual(labels(id), labels("explicit-" + (i + 1)), id));
  return cases;
}
