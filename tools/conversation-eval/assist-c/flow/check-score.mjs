// Run after run48. Check that a good panel trace and deliberately corrupted
// copies receive different verdicts even when the full panel text is unchanged.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const traces = JSON.parse(readFileSync(".artifacts/event-flow/1280.json", "utf8"));
function score() {
  return JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("score.mjs", import.meta.url)), "-"],
    { input: JSON.stringify(traces), encoding: "utf8" })).results;
}
assert.ok(score().every(r => r.pass));
const turn = (id, n = 1) => traces.filter(r => r.id === id)[n - 1];
delete turn("M01", 4).state.event;
turn("M02", 4).changes[0].view = "rank";
turn("M03", 4).answer = turn("M03", 4).answer.replace("地下道南口", "別地点");
turn("M04", 4).changes = [];
turn("M10", 4).answer = turn("M10", 4).answer.replace("-123件", "+123件");
turn("S01").answer = turn("S01").answer.replace("360件", "309件");
turn("S06").answer = turn("S06").answer.replace("欠測", "0件");
turn("S08").answer = turn("S08").answer.replace("2026-06-06", "2026-06-05");
assert.deepEqual(score().filter(r => !r.pass).map(r => r.id),
  ["M01", "M02", "M03", "M04", "M10", "S01", "S06", "S08"]);
console.log("Detected all 8 corruptions");
