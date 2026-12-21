// Run from the repository root. No provider requests unless explicitly enabled.
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { scenarios } from "../../.agents/skills/toyama-decision-test/scripts/cases.mjs";
import { replay } from "./replay.mjs";

const original = "a1019dd096d89acc4a761a9e63541391f31f24ac";
const root = resolve(".artifacts/conversation/eval");
const git = (...args) => execFileSync("git", args, {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
});

// Pin A to the pre-change sources; do not approximate an old parser by
// switching the new one to v1 requests. Keep the working tree untouched.
async function bundle(folder, name, contents, pinned = false) {
  const outfile = join(folder, name + ".cjs");
  const browser = name.startsWith("client");
  const plugins = pinned ? [{
    name: "baseline",
    setup(b) {
      b.onLoad({ filter: /\/(?:src|apps\/web\/src)\/conversation\/.*\.(?:ts|js)$/ }, ({ path }) => ({
        contents: git("show", original + ":" + relative(process.cwd(), path)), loader: path.endsWith(".ts") ? "ts" : "js",
      }));
    },
  }] : [];
  await build({
    stdin: { contents, resolveDir: process.cwd() }, plugins, bundle: true, format: "cjs", platform: "node",
    external: ["@aws-sdk/*"], outfile, define: { "import.meta.env": "{}" }, logLevel: "silent",
    ...(browser && { banner: { js: "let transport; const fetch = (...args) => transport(...args);" } }),
  });
  return createRequire(import.meta.url)(outfile);
}

const client = `
  export { createConversation } from "./apps/web/src/conversation/conversation.js";
  export { resolveTurn, assertPlan } from "./apps/web/src/conversation/decision.ts";
  export function setTransport(handler) { transport = handler; }
`;
const server = `
  export { turn, expectedTool } from "./src/conversation/contract.ts";
  export { routeTurn } from "./src/conversation/router.ts";
`;

async function run(dir, output) {
  const { values: args } = parseArgs({ options: {
    split: { type: "string", default: "calibration" }, live: { type: "boolean" },
    regression: { type: "boolean" }, threshold: { type: "string" }, freeze: { type: "boolean" }, lock: { type: "string" },
  } });
  const { split, live = false, freeze = false } = args;
  if (args.regression && (live || freeze || args.lock)) throw Error("The v1 regression set is offline only");
  const threshold = Number(args.threshold ?? (live || freeze ? NaN : .8));
  if ((live && freeze) || !["calibration", "holdout"].includes(split) || !(threshold >= 0 && threshold <= 1))
    throw Error("Specify --split calibration|holdout and an explicit --threshold 0..1 for live or freeze");
  const current = await bundle(dir, "current", server + `
    export * as dataset from "./tools/conversation-eval/cases.ts";
    export * as previous from "./tools/conversation-eval/cases-v1.ts";
    export * from "./tools/conversation-eval/score.ts";
    export { liveModels, decisionRequest } from "./src/conversation/models.ts";
    export { evidence } from "./src/conversation/review.ts";
    export { purposeForTurn } from "./src/conversation/contract.ts";
  `);
  const { validate, score, digest, budget } = current;
  const { version, examples } = args.regression ? current.previous : current.dataset;
  const excluded = scenarios.flatMap(item => item.steps.map(step => step.text));
  if (!args.regression) excluded.push(...current.previous.examples.map(row => row.text));
  validate(examples, excluded);
  const rows = examples.filter(row => row.split === split);
  if (rows.length !== (split === "calibration" ? 50 : 100)) throw Error("dataset size mismatch");
  const old = await bundle(dir, "original", server, true);
  const front = await bundle(dir, "client", client);
  const legacy = await bundle(dir, "client-v1", client, true);
  const env = process.env;
  const nova = env.CONVERSATION_EVAL_MODEL ?? "amazon.nova-lite-v1:0";
  const prices = { decide: Number(env.DECIDE_MAX_JPY), review: Number(env.REVIEW_MAX_JPY), analyze: Number(env.ANALYZE_MAX_JPY) };
  const limit = Number(env.EVAL_MAX_JPY);
  const charged = live || freeze ? budget(limit, prices) : null;
  if (charged && prices.decide > limit) throw Error("Initial decision would exceed budget");
  const manifest = {
    version, dataset: digest(examples), threshold, ids: rows.map(row => row.id), split,
    current: git("rev-parse", "HEAD").trim(), original,
    implementation: digest(["current.cjs", "original.cjs", "client.cjs", "client-v1.cjs"].map(name => readFileSync(join(dir, name), "utf8"))
      .concat(["run.mjs", "replay.mjs"].map(name => readFileSync("tools/conversation-eval/" + name, "utf8")))),
    decisions: current.decisionRequest({ version: 2 }).model, nova, region: "ap-northeast-1",
    budgetJPY: charged ? limit : 0, ...(charged && { maxJPYPerCall: prices }),
  };
  const hash = digest(manifest);
  const write = (file, obj) => writeFileSync(join(output, file), JSON.stringify(obj, null, 2) + "\n");
  write("manifest.json", { hash, manifest, mode: freeze ? "freeze" : live ? "live" : "offline" });
  if (freeze) { console.log("Frozen evaluation manifest", hash); return; }
  if (live && (!args.lock || !current.matchingLock(JSON.parse(readFileSync(args.lock, "utf8")), manifest)))
    throw Error("The approved, frozen manifest must match this run");
  if (live && (!env.CONVERSATION_PROFILE || !env.OPENAI_SECRET_ARN || env.CONVERSATION_PROFILE === "default"))
    throw Error("Dedicated trial credentials required");
  if (live && split === "holdout")
    writeFileSync(join(root, version + "-holdout.started"), hash, { flag: "wx" });
  const models = live ? await current.liveModels(env.CONVERSATION_PROFILE, env.OPENAI_SECRET_ARN, nova,
    { decisionLimit: 3 * rows.length, agentLimit: 4 * rows.length }) : null;

  // v1 used every fifth paraphrase. v2 groups are shorter, so use their last question.
  const lowConfidence = new Set(rows.flatMap((row, i) =>
    (args.regression ? row.id.endsWith("-5") : rows[i - 1]?.group === row.group && rows[i + 1]?.group !== row.group)
      ? [row.id] : []));
  const observations = { A: [], B: [], C: [] };
  let exhausted = false;
  for (const row of rows) {
    for (const arm of ["A", "B", "C"]) {
      const start = performance.now(), before = charged?.usedJPY ?? 0;
      const result = { id: row.id, calls: { decide: 0, review: 0, analyze: 0 } };
      try {
        const backend = arm === "A" ? old : current;
        const completed = await replay(arm === "A" ? legacy : front, row, async (body, signal) => {
          const t = backend.turn.parse(body);
          if ((arm === "A") !== !t.version) throw Error("bad version");
          // No gold answers used by fixed adapters. Exercise all three routes
          // using local evidence and deliberately low confidence in v2.
          const choices = {
            purpose: t.purpose ?? current.purposeForTurn(t), time: current.evidence(t).time.kind,
            aggregation: ["sum", "mean"].includes(t.candidate.metric) ? t.candidate.metric : "unspecified",
          };
          const fixed = {
            decide: () => arm === "A"
              ? { view: t.need === "direct" ? t.candidate.view : t.need === "clarify" ? "clarify" : "analysis",
                  time: choices.time, aggregation: choices.aggregation }
              : Object.fromEntries(Object.entries(choices).map(([key, choice]) =>
                  [key, { choice, confidence: key === "purpose" && lowConfidence.has(row.id) ? .6 : .99 }])),
            review: (_t, _signal, fields) => Object.fromEntries(fields.map(k => [k, choices[k]])),
            analyze: input => backend.expectedTool(input),
          };
          const adapter = Object.fromEntries(Object.keys(fixed).map(key => [key, async (...args) => {
            if (charged && !charged.reserve(key)) { exhausted = true; throw Error("budget"); }
            if (live) result.calls[key]++;
            return (models ?? fixed)[key](...args);
          }]));
          return backend.routeTurn(t, signal, adapter, { threshold, review: arm === "C", trace: trace => {
            result.fields = trace.first;
            result.first = trace.first?.purpose.choice;
            result.confidence = trace.first?.purpose.confidence;
            result.final = trace.finalPurpose;
            result.reason = trace.reason;
            result.operation = trace.finalOperation;
            if (!live) result.simulated = trace.calls;
          } });
        });
        result.local = completed.local;
        result.answer = completed.answer;
        if (completed.local) result.final = completed.localPurpose;
      } catch {
        result.reason = exhausted ? "budget" : result.reason ?? "failed";
      }
      result.durationMs = performance.now() - start;
      result.reservedJPY = (charged?.usedJPY ?? 0) - before;
      appendFileSync(join(output, "results.jsonl"), JSON.stringify({ arm, ...result }) + "\n");
      if (exhausted) break;
      observations[arm].push(result);
    }
    if (exhausted) break;
  }
  const summaries = {};
  for (const arm of ["A", "B", "C"]) {
    const records = observations[arm];
    const report = score(arm, rows, records, threshold, live && !exhausted);
    summaries[arm] = report;
    console.log(arm, "task", report.task.correct + "/" + report.task.total,
      live && report.initial ? "first " + report.initial.correct + "/" + report.initial.total : "", "skipped", report.skipped);
  }
  write("summary.json", { hash, mode: live ? "live" : "offline", exhausted, reservedJPY: charged?.usedJPY ?? 0, summaries });
  if (exhausted) process.exitCode = 2;
  else if (Object.values(summaries).some(s => s.task.correct === 0)) process.exitCode = 1;
}

mkdirSync(root, { recursive: true });
const output = mkdtempSync(join(root, "run-"));
console.log("Artifacts:", relative(process.cwd(), output));
const dir = join(output, "build");
try { await run(dir, output); }
catch (error) {
  if (!process.argv.includes("--live")) console.error(error.message);
  console.error("Evaluation stopped. Check arguments, baseline commit, dependencies, budget, lock and profile.");
  process.exitCode = 1;
}
finally { rmSync(dir, { recursive: true, force: true }); }
