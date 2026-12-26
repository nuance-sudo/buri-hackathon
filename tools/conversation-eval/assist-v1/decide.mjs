import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { suggest } from "../../../dist/conversation/assist.js";
import {
  decisionBody,
  directLimits,
} from "../../../dist/conversation/direct/request-size.mjs";
import { ledger } from "../guard.mjs";

const frozenSHA256 =
  "e2db4afbe3b1fc3a00666e9db2d2301e2d01e1adb3211945947345483f45adcc";
const sha = (value) => createHash("sha256").update(value).digest("hex");
const region = "ap-northeast-1";
const timeoutMs = 10000;
const endpoint = "https://api.openai.com/v1/decisions";
const orders = ["normal", "reverse"];

function ordered(questions, order) {
  return questions.map((q) => ({
    ...q,
    choices: order === "reverse" ? [...q.choices].reverse() : q.choices,
  }));
}

async function prepare(cases) {
  assert.equal(cases.length, 100);
  assert.equal(new Set(cases.map((c) => c.id)).size, cases.length);
  const batch = [];
  for (const order of orders) {
    for (const { id, text } of cases) {
      await suggest(
        { assist: true, phase: "submit", text },
        async (input, questions) => {
          assert.deepEqual(input, { text });
          assert.deepEqual(
            questions.map((q) => q.name),
            ["card", "first", "second"],
          );
          assert.deepEqual(
            questions.map((q) => q.choices.length),
            [5, 28, 28],
          );
          const body = decisionBody(input, ordered(questions, order));
          assert.equal(JSON.parse(body).model, "gpt-6-luna");
          assert.ok(Buffer.byteLength(body) <= directLimits.bytes);
          batch.push({ id, text, order, body });
          return Object.fromEntries(
            questions.map((q) => [q.name, { choice: "none" }]),
          );
        },
      );
    }
  }
  assert.equal(batch.length, 200);
  return batch;
}

function usageCounters(usage) {
  if (!usage || typeof usage !== "object" || Array.isArray(usage)) return;
  const counters = {};
  for (const [key, value] of Object.entries(usage)) {
    if (!/^[a-z][a-z0-9_]{0,63}$/.test(key)) continue;
    if (Number.isFinite(value) && value >= 0) counters[key] = value;
    else if (key.endsWith("_details")) {
      const detail = usageCounters(value);
      if (detail) counters[key] = detail;
    }
  }
  if (Object.keys(counters).length) return counters;
}

export async function connect(manifest) {
  const {
    CONVERSATION_PROFILE: profile,
    OPENAI_SECRET_ARN: arn,
    EVAL_MAX_JPY,
    DECIDE_MAX_JPY,
  } = process.env;
  const account =
    /^arn:aws:secretsmanager:ap-northeast-1:(\d{12}):secret:[\w/+=.@-]+$/.exec(
      arn,
    )?.[1];
  if (
    !profile?.trim() ||
    profile.trim() === "default" ||
    !account ||
    account === "000000000000"
  )
    throw Error("Set CONVERSATION_PROFILE and OPENAI_SECRET_ARN for Tokyo");
  const limitJPY = Number(EVAL_MAX_JPY);
  const perCallJPY = Number(DECIDE_MAX_JPY);
  const budget = ledger({ decide: perCallJPY }, limitJPY, {
    decide: manifest.plannedCalls,
  });
  Object.assign(manifest, {
    limitJPY,
    perCallJPY,
    destinationSHA256: sha(JSON.stringify([profile, arn])),
  });
  const { fromIni } = await import("@aws-sdk/credential-provider-ini");
  const { STSClient, GetCallerIdentityCommand } =
    await import("@aws-sdk/client-sts");
  const { createDirectDecider } =
    await import("../../../dist/conversation/models.js");
  const config = {
    credentials: fromIni({ profile }),
    region,
    maxAttempts: 1,
    ignoreConfiguredEndpointUrls: true,
  };
  const sts = new STSClient(config);
  try {
    const identity = await sts.send(new GetCallerIdentityCommand({}), {
      abortSignal: AbortSignal.timeout(timeoutMs),
    });
    if (identity.Account !== account) throw Error("Account mismatch");
  } finally {
    sts.destroy();
  }
  return { budget, config, arn, createDirectDecider };
}

// The existing decider consumes the response. Observe its JSON read in-process
// to time the provider request independently of Secrets Manager and scoring.
async function runOne(item, row, connection) {
  const { budget, config, arn, createDirectDecider } = connection;
  const signal = AbortSignal.timeout(timeoutMs);
  const decide = createDirectDecider(
    config,
    arn,
    signal,
    async () => budget.reserve("decide"),
    () => {},
  );
  const original = globalThis.fetch;
  let start;
  try {
    globalThis.fetch = async (url, options) => {
      assert.equal(url, endpoint);
      assert.equal(options.method, "POST");
      assert.equal(options.body, item.body);
      assert.equal(row.attempted, false);
      signal.throwIfAborted();
      row.attempted = true;
      start = performance.now();
      const response = await original(url, options);
      row.httpStatus = response.status;
      const read = response.json.bind(response);
      response.json = async () => {
        const raw = await read();
        row.ms = performance.now() - start;
        row.usage = usageCounters(raw?.usage);
        return raw;
      };
      return response;
    };
    row.prediction = await suggest(
      { assist: true, phase: "submit", text: item.text },
      (input, questions) => decide(input, ordered(questions, item.order)),
    );
    row.status = "ok";
  } catch {
    row.status = "error";
    row.error = budget.usage().exhausted
      ? "budget"
      : signal.aborted
        ? "timeout"
        : !row.attempted
          ? "preflight"
          : row.httpStatus >= 400
            ? "http"
            : row.httpStatus
              ? "invalid"
              : "network";
  } finally {
    globalThis.fetch = original;
    if (start !== undefined && row.ms === undefined)
      row.ms = performance.now() - start;
  }
}

export async function collect(cases, out, live = false) {
  assert.equal(typeof live, "boolean");
  const bytes = readFileSync(new URL("./cases.jsonl", import.meta.url));
  assert.deepEqual(
    cases,
    bytes.toString("utf8").trim().split("\n").map(JSON.parse),
  );
  const sha256 = sha(bytes);
  if (live && sha256 !== frozenSHA256)
    throw Error("Frozen input hash mismatch");
  const batch = await prepare(cases);
  const manifest = {
    version: "assist-v1",
    commit: "c1324a3b9980dd223601f03b595fa70306a71c05",
    model: "gpt-6-luna",
    mode: live ? "live" : "offline",
    sha256,
    requestSha256: sha(JSON.stringify(batch.map((item) => item.body))),
    orders,
    plannedCalls: batch.length,
    questionsPerCall: 3,
    timeoutMs,
    region,
    calls: 0,
    questions: 0,
    reservedJPY: 0,
    stopReason: live ? null : "offline",
    startedAt: new Date().toISOString(),
  };
  assert.equal(
    manifest.requestSha256,
    "a93723c240458cc086408ecfc5ecbcf4af46687fdc90177eef9b6385bbbdce7f",
  );
  mkdirSync(out, { recursive: true });
  const path = join(out, "manifest.json");
  const calls = join(out, "calls.jsonl");
  if (live) writeFileSync(join(out, "live.started"), sha256, { flag: "wx" });
  const save = () =>
    writeFileSync(path, JSON.stringify(manifest, null, 2) + "\n");
  save();
  writeFileSync(calls, "");
  let connection;
  if (live) {
    try {
      connection = await connect(manifest);
    } catch {
      manifest.stopReason = "configuration_or_credentials";
    }
    save();
  }
  for (const item of batch) {
    const row = {
      id: item.id,
      order: item.order,
      attempted: false,
      status: live ? "skipped" : "offline",
    };
    if (connection && !manifest.stopReason) {
      await runOne(item, row, connection);
      if (row.attempted) manifest.calls++;
      manifest.questions = manifest.calls * manifest.questionsPerCall;
      manifest.reservedJPY = connection.budget.usage().reservedJPY;
      if (row.error) manifest.stopReason = row.error;
    }
    appendFileSync(calls, JSON.stringify(row) + "\n");
    if (row.status === "error" || row.attempted) save();
  }
  manifest.finishedAt = new Date().toISOString();
  save();
  return manifest;
}
