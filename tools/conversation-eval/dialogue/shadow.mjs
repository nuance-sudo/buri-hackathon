// Rebuild the synthetic dev trace on each invocation. Never upload an arbitrary replay file.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { question, requests, selected, gate } from "./dispatch.mjs";
import { ledger } from "../guard.mjs";
import { decisionBody } from "../../../src/conversation/direct/request-size.mjs";

const [, , mode = "offline", lock] = process.argv;
assert.ok(["offline", "freeze", "live"].includes(mode) && (mode === "live") === !!lock);
const dir = "tools/conversation-eval/dialogue/";
const [out] = execFileSync(process.execPath, [dir + "run.mjs", "dev"], { encoding: "utf8" }).split("\n");
console.log(out);
const load = f => JSON.parse(readFileSync(f, "utf8"));
const lines = f => readFileSync(out + "/" + f + ".jsonl", "utf8").trim().split("\n").map(JSON.parse);
const data = lines("dev.inputs"), rows = lines("predictions");
const batch = requests(data, rows);
const extra = [];
const labels = load(dir + "routes.json");
const expected = {};
for (const d of data) for (const t of d.turns) {
  if (t.input.type === "say") expected[t.id] = labels[t.id] ?? "execute";
}
for (const id of Object.keys(labels)) assert.ok(expected[id]);
for (const [anchor, text, route] of load(dir + "probes.json")) {
  const d = data.find(d => d.turns.some(t => t.id === anchor));
  const seen = d.turns.slice(0, d.turns.findIndex(t => t.id === anchor) + 1);
  const history = seen.map(t => ({ input: t.input, result: rows.find(r => r.id === t.id).actual }));
  const id = "probe-" + (extra.length + 1);
  extra.push({ id, route });
  const reason = gate(text, undefined, history);
  if (reason) batch.push({ id, reason, input: { text, history, base: history.at(-1).result.state } });
}
const wanted = { ...expected, ...Object.fromEntries(extra.map(p => [p.id, p.route])) };
for (const route of Object.values(wanted)) selected({ route: { choice: route } });
const bodies = batch.map(b => decisionBody(b.input, [question]));
assert.ok(bodies.every(b => Buffer.byteLength(b) <= 128 * 1024));
writeFileSync(out + "/requests.jsonl", bodies.join("\n") + "\n");
const predictions = {};
for (const id of Object.keys(wanted)) predictions[id] = { choice: "execute", delegated: false };
for (const b of batch) predictions[b.id] = { choice: null, delegated: true, reason: b.reason };
const sha = v => createHash("sha256").update(v).digest("hex");
const { CONVERSATION_PROFILE: profile, OPENAI_SECRET_ARN: arn, EVAL_MAX_JPY, DECIDE_MAX_JPY } = process.env;
const max = Number(EVAL_MAX_JPY), price = Number(DECIDE_MAX_JPY);
if (mode !== "offline") {
  const account = /^arn:aws:secretsmanager:ap-northeast-1:(\d{12}):secret:[\w/+=.@-]+$/.exec(arn)?.[1];
  assert.ok(profile && profile !== "default" && account && account !== "000000000000");
  const budget = ledger({ decide: price }, max, { decide: batch.length });
  assert.ok(Math.ceil(price * 1e6) * batch.length <= Math.floor(max * 1e6));
  const files = [dir + "shadow.mjs", dir + "dispatch.mjs", dir + "run.mjs", "tools/stickler/dispatch.py",
    "tools/conversation-eval/guard.mjs", "dist/conversation/models.js", "dist/conversation/direct/request-size.mjs"];
  const manifest = { calls: batch.length, price, max, destination: sha(profile + arn),
    requests: sha(JSON.stringify(bodies)), labels: sha(JSON.stringify(wanted)),
    code: files.map(f => sha(readFileSync(f))) };
  writeFileSync(out + "/plan.json", JSON.stringify(manifest, null, 2));
  if (mode === "freeze") { console.log(manifest); process.exit(0); }
  assert.deepEqual(load(lock), manifest);
  const { fromIni } = await import("@aws-sdk/credential-provider-ini");
  const { STSClient, GetCallerIdentityCommand } = await import("@aws-sdk/client-sts");
  const { createDirectDecider } = await import("../../../dist/conversation/models.js");
  const config = { credentials: fromIni({ profile }), region: "ap-northeast-1", maxAttempts: 1, ignoreConfiguredEndpointUrls: true };
  assert.equal((await new STSClient(config).send(new GetCallerIdentityCommand({}))).Account, account);
  writeFileSync(lock + ".started", out, { flag: "wx" });
  for (const { id, input } of batch) {
    const decide = createDirectDecider(config, arn, AbortSignal.timeout(10000),
      async () => budget.reserve("decide"), () => {});
    try {
      predictions[id].choice = selected(await decide(input, [question]));
    } catch {
      predictions[id].choice = "error";
      process.exitCode = 1;
    }
    appendFileSync(out + "/calls.jsonl", JSON.stringify({ id, ...predictions[id], ...budget.usage() }) + "\n");
    if (process.exitCode) break;
  }
}
writeFileSync(out + "/dispatch.json", JSON.stringify({ mode, expected: wanted, predictions }, null, 2));
execFileSync(process.env.STICKLER_PYTHON ?? "python3", ["tools/stickler/dispatch.py", out], { stdio: "inherit" });
