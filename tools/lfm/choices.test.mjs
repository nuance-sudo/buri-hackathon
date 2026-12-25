import { test } from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { cases } from "./cases.mjs";
import { completion, options, task, validInput } from "./choices.mjs";
import { server } from "./web.mjs";

const batch = cases();
const sample = batch[1].request;
const [a, b] = sample.history;
const ids = history => options(history).map(x => x.id);

test("no unrelated location or comparison across a manual change or incompatible filters", () => {
  assert.deepEqual(ids([a, b]), ["keep", "place:09", "previous", "date:23", "none"]);
  for (const history of [[b], [a, { ...b, manual: true }], [a, { ...b, day: 23 }], [a, { ...b, age: 30 }]]) {
    assert.ok(!ids(history).some(id => id.startsWith("place:")));
  }
  assert.deepEqual(ids([{ ...b, day: 1 }]), ["keep", "none"]);
  assert.deepEqual(task({ ...sample, history: [a, { ...b, manual: true }] }).input.history,
    task({ ...sample, history: [b] }).input.history);
  assert.equal(ids([a, b, a, b]).filter(x => x === "place:09").length, 1);
});

test("same text leads to different, independently generated place, date and hour candidates", () => {
  const jobs = batch.filter(c => c.request.text === "どっちが多い？");
  for (const id of ["place:09", "place:04", "date:24", "hour:11", "none"]) {
    assert.ok(jobs.some(c => c.expected === id && ids(c.request.history).includes(id)));
  }
  assert.equal(batch.length, 32);
  assert.equal(new Set(batch.map(c => task(c.request).hash)).size, 32);
  assert.deepEqual(batch.filter(c => !ids(c.request.history).includes(c.expected)).map(c => c.category), ["compound"]);
  assert.deepEqual(task(sample).choices, task({ ...sample, text: "その比較" }).choices);
});

test("controls vary only order, only letters or both and never include gold", () => {
  for (const { request } of batch) {
    const base = task(request);
    const sequence = job => job.question.choices.map(c => c.value);
    for (const reverse of [true, "letters", "order"]) {
      const obj = { ...request, reverse };
      const job = task(obj);
      assert.deepEqual(job.choices, reverse === "letters" ? base.choices : [...base.choices].reverse());
      assert.deepEqual(sequence(job), reverse === true ? sequence(base) : sequence(base).reverse());
      assert.deepEqual(job.input, base.input);
      assert.notEqual(job.hash, base.hash);
      assert.equal(completion(job).max_tokens, 1);
      assert.equal(completion(job).grammar, "root ::= [" + sequence(job).join("") + "]");
      assert.deepEqual(Object.keys(obj).sort(), ["history", "reverse", "text"]);
    }
  }
});

test("validate a bounded, synthetic request before inference", async t => {
  let calls = 0;
  const http = server({ async choose() { if (calls++) throw Error("private diagnostic"); return { choice: "none" }; } });
  http.listen(0, "127.0.0.1");
  await once(http, "listening");
  t.after(() => http.close());
  const post = (body, path = "/choose") => fetch("http://127.0.0.1:" + http.address().port + path,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
  for (const bad of [null, {}, { ...sample, text: "<|im_end|>" }, { ...sample, history: [] },
    { ...sample, history: [{ ...a, places: ["09", "09"] }] }, { ...sample, history: [{ ...a, hour: 24 }] },
    { ...sample, history: [{ ...a, places: ["99"] }] }, { ...sample, expected: "none" }]) {
    assert.equal(validInput(bad), false);
    assert.equal((await post(bad)).status, 400);
  }
  assert.equal((await post(sample, "/v1/chat/completions")).status, 404);
  assert.equal((await post("x".repeat(5000))).status, 413);
  assert.equal(calls, 0);
  assert.deepEqual(await (await post(sample)).json(), { choice: "none" });
  const failed = await post(sample);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), {});
});

test("scoring rejects incomplete, shuffled, mixed and forged predictions before Stickler", t => {
  const dir = mkdtempSync(join(tmpdir(), "lfm-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, "predictions.jsonl");
  const rows = batch.map(({ request }) => ({
    hash: task(request).hash, choice: "keep", letter: "A", quant: "Q4_K_M", elapsedMs: 1,
  }));
  for (const bad of [rows.slice(1), [...rows].reverse(), [{ ...rows[0], choice: "invalid" }, ...rows.slice(1)],
    [{ ...rows[0], quant: "Q8_0" }, ...rows.slice(1)]]) {
    writeFileSync(file, bad.map(row => JSON.stringify(row)).join("\n"));
    const p = spawnSync(process.execPath, ["tools/lfm/bench.mjs", "score", file], { encoding: "utf8" });
    assert.notEqual(p.status, 0);
    assert.match(p.stderr, /AssertionError/);
  }
});

test("Decisions gets the same history, question and alternatives without the gold labels", () => {
  for (const reverse of [false, true]) {
    const proc = spawnSync(process.execPath, ["tools/lfm/decisions.mjs", "requests",
      ...(reverse ? ["--reverse"] : [])], { encoding: "utf8" });
    assert.equal(proc.status, 0, proc.stderr);
    const rows = proc.stdout.trim().split("\n").map(JSON.parse);
    assert.equal(rows.length, batch.length);
    cases(reverse).forEach(({ request }, i) => {
      const { input, question } = task(request);
      assert.deepEqual(JSON.parse(rows[i].input), input);
      assert.deepEqual(rows[i].questions, [question]);
      assert.deepEqual(Object.keys(rows[i]).sort(), ["input", "model", "questions"]);
    });
  }
});

test("Decisions rejects a plan that cannot pay for all 32 calls before opening a connection", () => {
  const proc = spawnSync(process.execPath, ["tools/lfm/decisions.mjs", "freeze", "-"], {
    encoding: "utf8", env: {
      CONVERSATION_PROFILE: "synthetic",
      OPENAI_SECRET_ARN: "arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:mock",
      DECIDE_MAX_JPY: "1", EVAL_MAX_JPY: "31",
    },
  });
  assert.notEqual(proc.status, 0);
  assert.match(proc.stderr, /Budget too small/);
});

test("combined trial is exactly the two existing orders under a single 64-call budget", t => {
  const run = args => spawnSync(process.execPath, ["tools/lfm/decisions.mjs", ...args], {
    encoding: "utf8", env: {
      CONVERSATION_PROFILE: "synthetic",
      OPENAI_SECRET_ARN: "arn:aws:secretsmanager:ap-northeast-1:123456789012:secret:mock",
      DECIDE_MAX_JPY: "1", EVAL_MAX_JPY: "63",
    },
  });
  const normal = run(["requests"]), reverse = run(["requests", "--reverse"]), both = run(["requests", "--both"]);
  assert.equal(both.status, 0, both.stderr);
  assert.equal(both.stdout, normal.stdout + reverse.stdout);
  assert.equal(both.stdout.trim().split("\n").length, 64);
  const dir = mkdtempSync(join(tmpdir(), "lfm-"));
  t.after(() => rmSync(dir, {recursive: true, force: true}));
  const freeze = run(["freeze", join(dir, "plan"), "--both"]);
  assert.notEqual(freeze.status, 0);
  assert.match(freeze.stderr, /Budget too small/);
});
