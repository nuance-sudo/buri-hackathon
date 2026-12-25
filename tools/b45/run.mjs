// Run from the repository root. Only an explicit "live" can contact a provider.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { unzipSync, strFromU8 } from "fflate";
import { ledger } from "../conversation-eval/guard.mjs";
import { archive, batch, evaluate, requests, sha, submit } from "./batch.mjs";

const mode = process.argv[2] ?? "check";
assert.ok(process.argv.length <= 3 && ["check", "freeze", "live", "report"].includes(mode),
  "Usage: node tools/b45/run.mjs [check|freeze|live|report]");
const root = ".artifacts/b45", plan = root + "/plan.json", inputs = root + "/requests.jsonl";
const journal = root + "/plan.started", raw = root + "/predictions.jsonl";
const read = file => readFileSync(file, "utf8");
const readRows = file => read(file).trimEnd().split("\n").map(JSON.parse);
const create = (file, data) => writeFileSync(file, data, { mode: 0o600, flag: "wx" });
const append = (file, data) => appendFileSync(file, JSON.stringify(data) + "\n", { mode: 0o600 });

function budget(price, max) {
  const b = ledger({ decide: price }, max, { decide: batch.length });
  assert.ok(Math.ceil(price * 1e6) * batch.length <= Math.floor(max * 1e6), "Budget too small for both orders");
  return b;
}

function manifest() {
  const files = ["tools/b45/run.mjs", "tools/b45/batch.mjs", "tools/b45/cases.mjs", "tools/b45/compare.py",
    "tools/stickler/score.py", "tools/conversation-eval/guard.mjs", "src/passages/attributes.ts", "dist/passages/attributes.js",
    ...["b3", "b45", "place-aliases", "time", "calendar", "models", "direct/request-size"].flatMap(file =>
      ["src/conversation/" + file + (file.includes("/") ? ".mjs" : ".ts"),
        "dist/conversation/" + file + (file.includes("/") ? ".mjs" : ".js")])];
  return { calls: batch.length, model: "gpt-6-luna", requests: sha(requests),
    code: sha(JSON.stringify(files.map(file => sha(readFileSync(file))))) };
}

function environment() {
  const { CONVERSATION_PROFILE: profile, OPENAI_SECRET_ARN: arn, DECIDE_MAX_JPY, EVAL_MAX_JPY } = process.env;
  const account = /^arn:aws:secretsmanager:ap-northeast-1:(\d{12}):secret:[\w/+=.@-]+$/.exec(arn)?.[1];
  assert.ok(profile?.trim() && profile === profile.trim() && profile !== "default" && account && account !== "000000000000",
    "Specify a dedicated profile and Tokyo secret ARN");
  const price = Number(DECIDE_MAX_JPY), max = Number(EVAL_MAX_JPY);
  return { profile, arn, account, cost: { price, max, destination: sha(JSON.stringify([profile, arn])) } };
}

async function check() {
  assert.throws(() => budget(1, 59), /Budget/);
  const b = budget(1, 60);
  const records = [];
  for (const p of batch) {
    // Inject a single missed clarification in the reverse order.
    const id = p.reverse && p.expected === "ask:north" ? "keep" : p.expected;
    const choice = p.labels[p.menu.findIndex(c => c.id === id)];
    records.push(await submit(p, async () => {
      b.reserve("decide");
      return { action: { choice } };
    }));
  }
  assert.equal(b.usage().calls.decide, 60);
  assert.throws(() => b.reserve("decide"), /exhausted/);
  await assert.rejects(submit(batch[0], async () => ({ action: { choice: "?" } })));
  assert.throws(() => evaluate(records.slice(1)));
  assert.throws(() => evaluate(records.toReversed()));
  records[0].extra = "DO_NOT_EXPORT";
  const result = evaluate(records);
  const { normal, reversed, changed, bothCorrect } = result.scores;
  assert.deepEqual([normal.first, normal.operations, normal.clarifications, reversed.missed, changed, bothCorrect],
    [7, 28, 2, 1, 1, 29]);
  assert.deepEqual(reversed.sequences[3], { group: 4, firstTextError: 2, firstErrorAssumingButtons: 2 });
  const typo = records.map((row, i) => batch[i].group === 5 && batch[i].turn === 3 ? { ...row, id: "age:3" } : row);
  assert.deepEqual(evaluate(typo).scores.normal.sequences[4],
    { group: 5, firstTextError: 3, firstErrorAssumingButtons: null });
  const files = unzipSync(archive(result).zip);
  assert.deepEqual(Object.keys(files).sort(), ["cases.jsonl", "scores.json", "summary.md"]);
  assert.ok(Object.values(files).every(data => !strFromU8(data).includes(records[0].extra)));
  console.log("送信なし。合成7対話30発話の正解候補、両順の模擬回答、Stickler 採点、予算停止、ZIPの項目を確認。");
}

async function live({ profile, arn, account }, b) {
  const { fromIni } = await import("@aws-sdk/credential-provider-ini");
  const { STSClient, GetCallerIdentityCommand } = await import("@aws-sdk/client-sts");
  const { createDirectDecider } = await import("../../dist/conversation/models.js");
  const config = { credentials: fromIni({ profile }), region: "ap-northeast-1", maxAttempts: 1,
    ignoreConfiguredEndpointUrls: true };
  const identity = await new STSClient(config).send(new GetCallerIdentityCommand({}))
    .catch(() => { throw Error("Failed to check AWS account"); });
  assert.ok(identity.Account === account, "Wrong account");
  create(journal, "");
  create(raw, "");
  for (const p of batch) {
    const decide = createDirectDecider(config, arn, AbortSignal.timeout(10000), async () => {
      b.reserve("decide");
      append(journal, { hash: p.hash, ...b.usage() });
    }, () => {});
    const record = await submit(p, decide).catch(() => {
      throw Error("Stopped at reservation " + b.usage().calls.decide + ". Do not retry.");
    });
    append(raw, record);
  }
  console.log("60件を記録。再送せず report で採点できます。");
}

async function main() {
  if (mode === "check") return check();
  const mainTree = execFileSync("git", ["worktree", "list", "--porcelain", "-z"], { encoding: "utf8" }).split("\0")[0];
  assert.ok(mainTree.startsWith("worktree "));
  const dest = join(mainTree.slice("worktree ".length), "walkthrough", "kanburi-b45.zip");
  assert.ok(!existsSync(dest), "Existing archive");
  const env = mode === "report" ? undefined : environment();
  const cost = env?.cost ?? JSON.parse(read(plan)).cost;
  const b = budget(cost.price, cost.max);
  const frozen = { ...manifest(), cost };
  if (mode === "freeze") {
    await check();
    mkdirSync(dirname(root), { recursive: true });
    mkdirSync(root, { mode: 0o700 });
    create(inputs, requests);
    create(plan, JSON.stringify(frozen, null, 2) + "\n");
    console.log("送信前に %s を確認。全60回の予約額 %s 円、承認上限 %s 円。",
      inputs, Math.ceil(cost.price * 1e6) * batch.length / 1e6, cost.max);
    return;
  }
  assert.deepEqual(JSON.parse(read(plan)), frozen, "Plan changed");
  assert.equal(sha(read(inputs)), frozen.requests, "Frozen requests changed");
  if (mode === "live") {
    assert.ok(!existsSync(journal) && !existsSync(raw), "Already started. Do not retry.");
    return live(env, b);
  }
  const charges = readRows(journal);
  assert.equal(charges.length, batch.length);
  for (const [i, p] of batch.entries()) {
    b.reserve("decide");
    assert.deepEqual(charges[i], { hash: p.hash, ...b.usage() }, "Invalid reservation journal");
  }
  const { summary, zip } = archive(evaluate(readRows(raw)));
  mkdirSync(dirname(dest), { recursive: true });
  create(dest, zip);
  console.log(summary, dest);
}

await main();
