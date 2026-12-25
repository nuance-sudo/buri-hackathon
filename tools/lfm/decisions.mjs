// B-3. Export synthetic requests by default. Only "live PLAN" contacts a provider.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { cases } from "./cases.mjs";
import { task } from "./choices.mjs";
import { decisionBody, directLimits } from "../../src/conversation/direct/request-size.mjs";
import { ledger } from "../conversation-eval/guard.mjs";

const args = process.argv.slice(2);
const reverse = args.at(-1) === "--reverse";
const both = args.at(-1) === "--both";
if (reverse || both) args.pop();
const [mode = "requests", plan] = args;
assert.ok((mode === "requests" && args.length <= 1) ||
  (["freeze", "live"].includes(mode) && args.length === 2 && plan),
  "Usage: decisions.mjs [requests | freeze PLAN | live PLAN] [--reverse | --both]");

const batch = (both ? [...cases(), ...cases(true)] : cases(reverse)).map(({ request }) => task(request));
const bodies = batch.map(({ input, question }) => {
  const body = decisionBody(input, [question]);
  assert.ok(Buffer.byteLength(body) <= directLimits.bytes && question.choices.length <= directLimits.choices);
  return body;
});
if (mode === "requests") console.log(bodies.join("\n"));
else await trial();

async function trial() {
  const { CONVERSATION_PROFILE: profile, OPENAI_SECRET_ARN: arn, EVAL_MAX_JPY, DECIDE_MAX_JPY } = process.env;
  const account = /^arn:aws:secretsmanager:ap-northeast-1:(\d{12}):secret:[\w/+=.@-]+$/.exec(arn)?.[1];
  assert.ok(profile?.trim() && profile.trim() !== "default" && account && account !== "000000000000",
    "Expected a dedicated profile and a Tokyo secret ARN");
  const price = Number(DECIDE_MAX_JPY), max = Number(EVAL_MAX_JPY), calls = batch.length;
  const budget = ledger({ decide: price }, max, { decide: calls });
  assert.ok(Math.ceil(price * 1e6) * calls <= Math.floor(max * 1e6), "Budget too small for full batch");
  const compiled = await import("../../dist/conversation/direct/request-size.mjs");
  assert.ok(batch.every(({ input, question }, i) => compiled.decisionBody(input, [question]) === bodies[i]),
    "Rebuild dist before freezing provider requests");
  const sha = value => createHash("sha256").update(value).digest("hex");
  const files = ["decisions.mjs", "cases.mjs", "choices.mjs", "../conversation-eval/guard.mjs",
    "../../src/conversation/direct/request-size.mjs", "../../dist/conversation/models.js",
    "../../dist/conversation/direct/request-size.mjs"];
  const manifest = { calls, price, max, reverse, both, destination: sha(JSON.stringify([profile, arn])),
    requests: sha(JSON.stringify(bodies)), code: files.map(f => sha(readFileSync(new URL(f, import.meta.url)))) };
  if (mode === "freeze") {
    writeFileSync(plan, JSON.stringify(manifest, null, 2) + "\n", { flag: "wx" });
    console.log(JSON.stringify(manifest));
    return;
  }
  const lock = realpathSync(plan);
  assert.deepEqual(JSON.parse(readFileSync(lock, "utf8")), manifest);
  const { fromIni } = await import("@aws-sdk/credential-provider-ini");
  const { STSClient, GetCallerIdentityCommand } = await import("@aws-sdk/client-sts");
  const { createDirectDecider } = await import("../../dist/conversation/models.js");
  const config = { credentials: fromIni({ profile }), region: "ap-northeast-1", maxAttempts: 1,
    ignoreConfiguredEndpointUrls: true };
  const identity = await new STSClient(config).send(new GetCallerIdentityCommand({}));
  assert.ok(identity.Account === account, "Wrong account");
  const journal = lock + ".started";
  writeFileSync(journal, "", { flag: "wx" });
  const rows = [];
  for (const { input, question, choices, hash } of batch) {
    const decide = createDirectDecider(config, arn, AbortSignal.timeout(10000), async () => {
      budget.reserve("decide");
      appendFileSync(journal, JSON.stringify({ hash, ...budget.usage() }) + "\n");
    }, () => {});
    const start = performance.now();
    const reply = await decide(input, [question]).catch(() => { throw Error("Decisions call failed, stopped"); });
    const elapsedMs = Math.round((performance.now() - start) * 100) / 100;
    const letter = reply.action?.choice;
    const index = question.choices.findIndex(c => c.value === letter);
    assert.ok(index >= 0, "Invalid choice");
    rows.push(JSON.stringify({ hash, letter, choice: choices[index].id, quant: "Decisions", elapsedMs }));
  }
  console.log(rows.join("\n"));
}
