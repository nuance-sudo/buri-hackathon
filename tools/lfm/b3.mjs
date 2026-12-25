// From the repository root. Only "live" can send the fixed 64 synthetic requests.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { strToU8, zipSync } from "fflate";
import { cases } from "./cases.mjs";
import { task } from "./choices.mjs";

const mode = process.argv[2];
assert.ok(process.argv.length === 3 && ["check", "prepare", "live", "report"].includes(mode),
  "Usage: node tools/lfm/b3.mjs check|prepare|live|report");
const root = ".artifacts/lfm-b3", plan = root + "/plan.json", raw = root + "/predictions.jsonl";
const main = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8" }).split("\0")[0];
assert.ok(main.startsWith("worktree "));
const folder = join(main.slice("worktree ".length), "walkthrough");
const dest = join(folder, "kanburi-lfm-b3.zip");
const call = (name, ...args) => execFileSync(process.execPath, ["tools/lfm/" + name + ".mjs", ...args],
  { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
const lines = rows => rows.map(row => JSON.stringify(row)).join("\n") + "\n";
const json = path => JSON.parse(readFileSync(path, "utf8"));
const baseline = json("tools/lfm/b2-baseline.json");
const probes = [...cases(), ...cases(true)].map(({request, category, expected}) => ({
  category, expected, ...task(request),
}));
const pairs = probes.map(p => [p.hash, p.expected, p.category]);
assert.equal(probes.length, 64);
assert.equal(createHash("sha256").update(JSON.stringify(pairs)).digest("hex"), baseline.digest,
  "Inputs, choices or gold labels changed since B-2");
const predictions = {}, scores = {};
mkdirSync(root, { recursive: true, mode: 0o700 });

function evaluate(model, rows) {
  assert.equal(rows.length, 64);
  assert.ok(rows.every(row => row.quant === model));
  const temp = mkdtempSync(root + "/scoring-");
  try {
    const files = ["base", "reverse"].map((name, i) => {
      const file = join(temp, name + ".jsonl");
      writeFileSync(file, lines(rows.slice(i * 32, (i + 1) * 32)));
      return file;
    });
    const result = JSON.parse(call("bench", "score", ...files));
    assert.equal(result.stickler, "1.1.0");
    for (const [i, side] of ["forward", "reverse"].entries()) {
      const half = rows.slice(i * 32, (i + 1) * 32);
      const stats = result[side];
      stats.unnecessaryClarifications = half.filter((r,j) => probes[j].expected !== "none" &&
        probes[j].choices.some(c => c.id === probes[j].expected) && r.choice === "none").length;
      stats.compoundDeclined = half[31].choice === "none";
    }
    predictions[model] = rows;
    scores[model] = result;
  } finally { rmSync(temp, { recursive: true, force: true }); }
}

// Replay the recorded letters. No GGUF downloads or inference are needed.
for (const quant of ["Q4_K_M", "Q8_0"]) {
  const { letters, ms } = baseline[quant];
  assert.equal(letters.length, 64);
  evaluate(quant, probes.map(({ hash, choices, question }, i) => {
    const letter = letters[i], index = question.choices.findIndex(c => c.value === letter);
    return { hash, quant, letter, choice: choices[index].id, elapsedMs: ms[i] };
  }));
}
assert.deepEqual(Object.values(scores).map(r => [r.forward.correct,r.reverse.correct,r.changed]), [[12,18,19],[10,15,26]]);
console.log("B-2 と同じ合成 32 問 × 2 順、正解候補と Stickler の再採点を確認しました。");
if (mode === "check") process.exit(0);
if (mode === "prepare") {
  assert.ok(!existsSync(plan + ".started") && !existsSync(raw) && !existsSync(dest), "Existing trial or report");
  const requests = call("decisions", "requests", "--both");
  const bodies = requests.trim().split("\n").map(JSON.parse);
  assert.equal(bodies.length, 64);
  bodies.forEach((b,i) => assert.deepEqual(b, {
    model: "gpt-6-luna", input: JSON.stringify(probes[i].input), questions: [probes[i].question],
  }));
  const info = JSON.parse(call("decisions", "freeze", plan, "--both"));
  assert.equal(info.calls, 64);
  writeFileSync(root + "/requests.jsonl", requests, { flag: "wx" });
  console.log("gpt-6-luna 合計 %d 回、予約見積もり %s 円、承認上限 %s 円。送信前の入力は %s/requests.jsonl",
    info.calls, Math.ceil(info.price * 1e6) * info.calls / 1e6, info.max, root);
  process.exit(0);
}

mkdirSync(folder, { recursive: true });
assert.ok(!existsSync(dest), "Archive already exists. Do not repeat the trial.");
if (mode === "live") {
  assert.ok(!existsSync(plan + ".started") && !existsSync(raw), "Already started. Never retry automatically.");
  assert.equal(call("decisions", "requests", "--both"), readFileSync(root + "/requests.jsonl", "utf8"));
  const results = call("decisions", "live", plan, "--both");
  writeFileSync(raw, results, { flag: "wx", mode: 0o600 });
}
const ledger = readFileSync(plan + ".started", "utf8").trim().split("\n").map(JSON.parse);
assert.equal(ledger.length, 64);
assert.ok(ledger.every((r,i) => r.hash === probes[i].hash && r.calls.decide === i+1));
const results = readFileSync(raw, "utf8").trim().split("\n").map(JSON.parse);
evaluate("Decisions", results.map(({hash, quant, letter, choice, elapsedMs}) => ({hash,quant,letter,choice,elapsedMs})));
const summary = [
  "# 勘ぶり。合成 32 問での操作選択", "",
  "| モデル | 順 | 正解 /32 | 正解候補を選択 /26 | 不要な確認 /26 | 必要な確認 /5 | 誤操作 /32 | 32問目を保留 | 中央値 / 95%点 (ms) |",
  "|---|---|---:|---:|---:|---:|---:|---|---|",
];
for (const [model, r] of Object.entries(scores)) {
  for (const [order,s] of [["通常",r.forward],["逆",r.reverse]]) {
    summary.push("| " + [model,order,s.correct,s.selectedCorrect,s.unnecessaryClarifications,s.abstainedCorrect,
      s.incorrectSelections,s.compoundDeclined ? "はい" : "いいえ",s.elapsedP50Ms + " / " + s.elapsedP95Ms].join(" | ") + " |");
  }
}
summary.push("", "候補を逆順に並べて上から英字を振り直した場合の比較", "");
for (const [m,r] of Object.entries(scores)) summary.push("- " + m + "　選択が変化 " + r.changed + "/32、両方正解 " + r.bothCorrect + "/32");
summary.push("", "32問目は正解候補がない。保留は誤操作を避けても正解には含めない。誤操作は今回選んだ操作で、地図に反映していない。",
  "時間は各順の初回を含む全32問。Q4・Q8 は過去のローカル HTTP 記録。Decisions は gpt-6-luna で、毎回の Secrets Manager 取得と API 通信を含む。", "");
const details = probes.map(({ input, expected, category, choices }, i) => ({
  number: i % 32 + 1, order: i < 32 ? "base" : "reverse", category, ...input, expected, choices,
  selected: Object.fromEntries(Object.entries(predictions).map(([m,rows]) => [m, rows[i].choice])),
}));
writeFileSync(dest, zipSync({
  "summary.md": strToU8(summary.join("\n")),
  "scores.json": strToU8(JSON.stringify(scores, null, 2)),
  "cases.jsonl": strToU8(lines(details)),
  "base.jsonl": strToU8(lines(predictions.Decisions.slice(0, 32))),
  "reverse.jsonl": strToU8(lines(predictions.Decisions.slice(32))),
}), {flag: "wx"});
console.log(summary.join("\n"), dest);
