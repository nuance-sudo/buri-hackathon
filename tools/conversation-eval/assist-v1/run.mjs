import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import assert from "node:assert/strict";
import { panel } from "./browser.mjs";
import { collect } from "./decide.mjs";

const [mode, out] = process.argv.slice(2);
assert(
  ["offline", "live"].includes(mode) && out,
  "run.mjs offline|live NEW_OUTPUT_DIRECTORY",
);
const dir = "tools/conversation-eval/assist-v1/";
const lines = (f) => readFileSync(f, "utf8").trim().split("\n").map(JSON.parse);
const cases = lines(dir + "cases.jsonl");
mkdirSync(out);
const python = process.env.STICKLER_PYTHON || "python3";
execFileSync(python, [
  "-c",
  "import sys; sys.path.insert(0,'tools/stickler'); import score",
]);
const base = "c1324a3b9980dd223601f03b595fa70306a71c05";
execFileSync("git", [
  "diff",
  "--exit-code",
  base,
  "--",
  "src",
  "apps/web",
  "tools/conversation-eval/replay.mjs",
  "tools/conversation-eval/guard.mjs",
  "tools/stickler",
  "package-lock.json",
  "tools/loop/package-lock.json",
]);
const hashes = Object.fromEntries(
  ["run.mjs", "panel.jsx", "browser.mjs", "score_assist.py", "decide.mjs"].map(
    (f) => [
      f,
      createHash("sha256")
        .update(readFileSync(dir + f))
        .digest("hex"),
    ],
  ),
);
const rows = [];
await panel(async (probe, browser) => {
  for (const c of cases) rows.push({ id: c.id, A: await probe(c) });
  const m = await collect(cases, out, mode === "live");
  const calls = lines(out + "/calls.jsonl");
  Object.assign(m, {
    browser,
    hashes,
    node: process.version,
    fixture: "synthetic-ja-1",
    date: "2026-06-13",
    hour: 11,
    viewport: [1280, 800],
    render: "input through two animation frames, local replay only",
    configured: Object.fromEntries(
      [
        "CONVERSATION_PROFILE",
        "OPENAI_SECRET_ARN",
        "EVAL_MAX_JPY",
        "DECIDE_MAX_JPY",
      ].map((k) => [k, !!process.env[k]?.trim()]),
    ),
  });
  writeFileSync(out + "/manifest.json", JSON.stringify(m, null, 2) + "\n");
  for (const [i, c] of cases.entries()) {
    for (const order of m.orders) {
      const call = calls.find((r) => r.id === c.id && r.order === order);
      const B = call.prediction ?? null;
      rows[i][order] = {
        status: call.status,
        B,
        C: B ? await probe(c, B) : null,
      };
    }
  }
  if (mode === "live" && calls.some((c) => c.status !== "ok"))
    process.exitCode = 1;
});
writeFileSync(
  out + "/panel.jsonl",
  rows.map((r) => JSON.stringify(r)).join("\n") + "\n",
);
execFileSync(python, [dir + "score_assist.py", out], { stdio: "inherit" });
