// Corrupt only the current response or map. Leave the full panel text intact.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

function failures(traces) {
  const { results } = JSON.parse(execFileSync(process.execPath,
    [fileURLToPath(new URL("score.mjs", import.meta.url)), "-"],
    { input: JSON.stringify(traces), encoding: "utf8" }));
  return results.filter(r => !r.pass).map(r => r.id + "." + r.turn);
}

const reverse = row => { row.answer = row.answer.replace("できません", "できます"); };
const corruptions = {
  "M01.4": row => { delete row.state.event; },
  "M02.4": row => { row.changes[0].view = "rank"; },
  "M03.3": row => { row.answer = row.answer.replace("マルート前が多い", "地下道南口が多い"); },
  "M03.4": row => { row.answer = row.answer.replace("地下道南口", "別地点"); },
  "M04.4": row => { row.changes = []; },
  "M06.1": row => { row.changes[0].hour = 16; },
  "M07.3": (row, previous) => { row.answer += "\n" + previous.answer; },
  "M07.4": (row, previous) => { row.answer = previous.answer; },
  "M08.3": reverse,
  "M09.2": reverse,
  "M09.3": reverse,
  "M10.1": row => { row.answer = row.answer.replace("2026-06-13", "2026-06-12"); },
  "M10.4": row => { row.answer = row.answer.replace("-123件", "+123件"); },
  "S01.1": row => { row.answer = row.answer.replace("360件", "309件"); },
  "S06.1": row => { row.answer = row.answer.replace("欠測", "0件"); },
  "S07.1": row => { row.answer += " 欠測"; },
  "S08.1": row => { row.answer = row.answer.replace("2026-06-06", "2026-06-05"); },
};

for (const width of [1280, 390]) {
  const traces = JSON.parse(readFileSync(`.artifacts/event-flow/${width}.json`, "utf8"));
  assert.deepEqual(failures(traces), []);
  for (const [key, corrupt] of Object.entries(corruptions)) {
    const [id, turn] = key.split(".");
    const copy = structuredClone(traces);
    const rows = copy.filter(row => row.id === id);
    corrupt(rows[turn - 1], rows[turn - 2]);
    assert.deepEqual(failures(copy), [key], `${width}px: ${key}`);
  }
  console.log(width, "Detected", Object.keys(corruptions).length, "corruptions");
}
