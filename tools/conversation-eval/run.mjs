// Run from the repository root. No provider requests unless explicitly enabled.
import { execFileSync } from "node:child_process";
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { join, relative, resolve } from "node:path";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { scenarios } from "../../.agents/skills/toyama-decision-test/scripts/cases.mjs";
import { replay } from "./replay.mjs";

const original = "a1019dd096d89acc4a761a9e63541391f31f24ac";
const conditionBaseline = "fb2728a5423293aeef3ae5a776c99fc3ab3019a1";
const domesticNova = "jp.amazon.nova-2-lite-v1:0";
const root = resolve(".artifacts/conversation/eval");
const git = (...args) => execFileSync("git", args, {
  encoding: "utf8", stdio: ["ignore", "pipe", "pipe"], env: { ...process.env, GIT_NO_LAZY_FETCH: "1" },
});

// Read each baseline directly from Git. Disabling a flag in the new client
// would still apply the new parser, changing the comparison.
async function bundle(folder, name, contents, pinned) {
  const outfile = join(folder, name + ".cjs");
  const browser = name.startsWith("client");
  const plugins = pinned ? [{
    name: "baseline",
    setup(b) {
      b.onLoad({ filter: /\/(?:src|apps\/web\/src)\/conversation\/.*\.(?:ts|js)$/ }, ({ path }) => ({
        contents: git("show", pinned + ":" + relative(process.cwd(), path)), loader: path.endsWith(".ts") ? "ts" : "js",
      }));
    },
  }] : [];
  await build({
    stdin: { contents, resolveDir: process.cwd() }, plugins, bundle: true, format: "cjs", platform: "node",
    external: ["@aws-sdk/*", "./harness.mjs"], outfile, define: { "import.meta.env": "{}" }, logLevel: "silent",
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

// Only model choices and normalized values leave the replay. Do not write
// raw candidate spans, messages, provider errors or credentials to disk.
function projectChoices(t, changes) {
  return changes?.map(({ field, op, id }) => {
    if (op !== "SET") return { field, op };
    const spec = t.conditions.find(s => s.field === field);
    return { field, op, value: spec.candidates.find(c => c.id === id)?.value };
  });
}

function fixedAdapter(current, backend, t, arm, low, paired) {
  const confidence = low ? .6 : .99;
  const rules = arm === "baseline" ? backend : current;
  const choices = {
    purpose: t.purpose ?? rules.purposeForTurn(t), time: rules.evidence(t).time.kind,
    aggregation: ["sum", "mean"].includes(t.candidate.metric) ? t.candidate.metric : "unspecified",
  };
  const answers = t.conditions ? current.fixedConditionAnswers(t) :
    Object.fromEntries(Object.entries(choices).map(([key, choice]) => [key, { choice, confidence: .99 }]));
  answers.purpose.confidence = confidence;
  return {
    decide: () => arm === "A"
      ? { view: t.need === "direct" ? t.candidate.view : t.need === "clarify" ? "clarify" : "analysis",
          time: choices.time, aggregation: choices.aggregation }
      : answers,
    review: (_t, _signal, fields) => Object.fromEntries(fields.map(k => [k, answers[k].choice])),
    // Use a single available completion only. Never consult the gold answer.
    ...(paired && { resolve: () => t.options.length === 2
      ? t.options.find(x => x !== "unavailable") : "unavailable" }),
    analyze: input => backend.expectedTool(input),
  };
}

async function run(dir, output) {
  const { values: args } = parseArgs({ options: {
    split: { type: "string" }, live: { type: "boolean" },
    extraction: { type: "boolean" }, ergo: { type: "boolean" }, analysis: { type: "boolean" }, conditions: { type: "boolean" },
    "decisions-only": { type: "boolean" }, "direct-spans": { type: "boolean" },
    regression: { type: "boolean" }, threshold: { type: "string" }, freeze: { type: "boolean" }, lock: { type: "string" },
  } });
  const directSpans = !!args["direct-spans"];
  if (directSpans && (!args.extraction || !args["decisions-only"] || args.split !== "calibration"))
    throw Error("Use --direct-spans with --extraction --decisions-only --split calibration");
  args.split ??= "calibration";
  const { split, live = false, freeze = false, conditions: paired = false } = args;
  const decisionsOnly = !!args["decisions-only"];
  if (decisionsOnly && (!args.extraction || split !== "calibration" || args.ergo))
    throw Error("Use --extraction --decisions-only for calibration only");
  if (args.extraction) {
    if (paired || args.analysis || args.regression || !["calibration","holdout"].includes(split) ||
        (args.ergo && split !== "calibration") || (live && freeze)) throw Error("Select one extraction stage");
    execFileSync("npm", ["run", "build"], { stdio: "inherit" });
    const dataset = await bundle(dir, "evaluation", `
      export * from "./tools/conversation-eval/v3.ts";
      export { score } from "./tools/conversation-eval/score.ts";
      export { analysisHoldout } from "./tools/conversation-eval/analysis.ts";
    `);
    const app = await bundle(dir, "client-pair", client + 'export { applyAutomatic } from "./apps/web/src/conversation/automatic.ts";');
    const { compare } = await import("./compare.mjs");
    return compare({ ...args, decisionsOnly, directSpans }, dataset, app, output);
  }
  if (args.ergo) throw Error("Use --extraction --ergo");
  if (paired && (args.analysis || args.regression)) throw Error("Select only one evaluation mode");
  if (args.regression && (args.analysis || live || freeze || args.lock)) throw Error("The v1 regression set is offline only");
  const threshold = Number(args.threshold ?? (live || freeze ? NaN : .8));
  if ((live && freeze) || !["calibration", "holdout"].includes(split) || !(threshold >= 0 && threshold <= 1))
    throw Error("Specify --split calibration|holdout and an explicit --threshold 0..1 for live or freeze");
  const current = await bundle(dir, "current", server + `
    export { analysisHoldout } from "./tools/conversation-eval/analysis.ts";
    export * as dataset from "./tools/conversation-eval/cases.ts";
    export * as previous from "./tools/conversation-eval/cases-v1.ts";
    export * from "./tools/conversation-eval/score.ts";
    export { liveModels, decisionRequest } from "./src/conversation/models.ts";
    export { evidence } from "./src/conversation/review.ts";
    export { fixedConditionAnswers } from "./src/conversation/condition-decision.ts";
    export { purposeForTurn } from "./src/conversation/contract.ts";
  `);
  const { validate, score, digest, budget } = current;
  const dataset = args.regression ? current.previous : current.dataset;
  const version = args.analysis ? "kanburi-analysis-1" : dataset.version;
  const examples = dataset.examples;
  const excluded = scenarios.flatMap(item => item.steps.map(step => step.text));
  if (!args.regression) excluded.push(...current.previous.examples.map(row => row.text));
  validate(examples, excluded);
  let rows = examples.filter(row => row.split === split);
  if (rows.length !== (split === "calibration" ? 50 : 100)) throw Error("dataset size mismatch");
  let harness;
  if (args.analysis) {
    validate(current.analysisHoldout, excluded.concat(examples.map(row => row.text)));
    rows = split === "holdout" ? current.analysisHoldout :
      examples.filter(row => row.split === "holdout" && row.category === "analysis");
    if (rows.length !== (split === "calibration" ? 10 : 8)) throw Error("analysis dataset size mismatch");
    const outfile = join(dir, "harness.mjs");
    await build({ entryPoints: ["src/conversation/harness.mts"], outfile, platform: "node",
      bundle: true, format: "esm", packages: "external" });
    harness = await import(pathToFileURL(outfile));
  }
  const pin = paired ? conditionBaseline : original;
  const baselineServer = server + (paired ? `
    export { purposeForTurn } from "./src/conversation/contract.ts";
    export { evidence } from "./src/conversation/review.ts";
  ` : "");
  const old = !args.analysis && await bundle(dir, "original", baselineServer, pin);
  const browser = client + (paired ? 'export { applyAutomatic } from "./apps/web/src/conversation/automatic.ts";' : "");
  const front = await bundle(dir, "client", browser);
  const legacy = !args.analysis && await bundle(dir, "client-v1", browser, pin);
  const env = process.env;
  const nova = env.CONVERSATION_EVAL_MODEL ?? (paired ? domesticNova : "amazon.nova-lite-v1:0");
  if (paired && nova !== domesticNova) throw Error("The condition trial requires domestic Nova 2 Lite");
  const prices = { decide: Number(env.DECIDE_MAX_JPY), review: Number(env.REVIEW_MAX_JPY), analyze: Number(env.ANALYZE_MAX_JPY) };
  const limit = Number(env.EVAL_MAX_JPY);
  const charged = live || freeze ? budget(limit, prices) : null;
  if (charged && prices.decide > limit) throw Error("Initial decision would exceed budget");
  const bundles = args.analysis ? ["current.cjs", "client.cjs", "harness.mjs"]
    : ["current.cjs", "original.cjs", "client.cjs", "client-v1.cjs"];
  const arms = paired ? ["baseline", "conditions"] : args.analysis ? ["C", "novaHarness", "ergoHarness"] : ["A", "B", "C"];
  const manifest = {
    version, dataset: digest(args.analysis ? rows : examples), threshold, ids: rows.map(row => row.id), split,
    current: git("rev-parse", "HEAD").trim(),
    ...(args.analysis ? { ergo: harness.ergoId, maxPasses: 3, maxReads: harness.maxAnalysisReads,
      dependencies: digest(readFileSync("package-lock.json", "utf8")) } : { original: pin }),
    ...(paired && { arms, review: true, probeMissingDecisions: true, resolvePrice: "review",
      dependencies: digest(readFileSync("package-lock.json", "utf8")) }),
    implementation: digest(bundles.map(name => readFileSync(join(dir, name), "utf8"))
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
  const marker = join(root, version + "-holdout.started");
  if (live && split === "holdout" && existsSync(marker)) throw Error("Holdout already started");
  const models = live ? await current.liveModels(env.CONVERSATION_PROFILE, env.OPENAI_SECRET_ARN, nova,
    { decisionLimit: arms.length * rows.length, agentLimit: 4 * rows.length, preflight: paired }) : null;
  // Validate the approved budget, lock, model, profile and secret before
  // consuming the single shared holdout for this dataset.
  if (live && split === "holdout") writeFileSync(marker, hash, { flag: "wx" });

  // v1 used every fifth paraphrase. v2 groups are shorter, so use their last question.
  const lowConfidence = new Set(rows.flatMap((row, i) =>
    (args.regression ? row.id.endsWith("-5") : rows[i - 1]?.group === row.group && rows[i + 1]?.group !== row.group)
      ? [row.id] : []));
  const observations = Object.fromEntries(arms.map(arm => [arm, []]));
  let exhausted = false;
  for (const row of rows) {
    for (const arm of arms) {
      const multi = arm.endsWith("Harness");
      const start = performance.now(), before = charged?.usedJPY ?? 0;
      const calls = { decide: 0, review: 0, analyze: 0, ...(paired && { resolve: 0 }) };
      const result = { id: row.id, calls, ...(!live && paired && { simulated: { ...calls } }) };
      const pinned = arm === "A" || arm === "baseline";
      const backend = pinned ? old : current;
      const enabled = arm === "conditions";
      let input, changes;
      const low = lowConfidence.has(row.id);
      try {
        const completed = await replay(pinned ? legacy : front, row, async (body, signal) => {
          const t = backend.turn.parse(body);
          if ((arm === "A") !== !t.version) throw Error("bad version");
          if (paired && enabled !== !!t.conditions) throw Error("unexpected condition route");
          input = t;
          const provider = models ?? fixedAdapter(current, backend, t, arm, low, paired);
          const methods = ["decide", "review", "analyze", ...(paired ? ["resolve"] : [])];
          const adapter = Object.fromEntries(methods.map(key => [key, async (...args) => {
            if (charged && !charged.reserve(key === "resolve" ? "review" : key)) { exhausted = true; throw Error("budget"); }
            if (live) result.calls[key]++;
            else if (paired) result.simulated[key]++;
            return provider[key](...args);
          }]));
          const analysis = !multi ? undefined : !live ? "fixed" : {
            model: harness.trialModel(env.CONVERSATION_PROFILE, arm === "novaHarness" ? nova : harness.ergoId),
            reserve: async () => {
              if (!charged.reserve("analyze")) { exhausted = true; throw Error("budget"); }
              result.calls.analyze++;
            },
          };
          const deadline = (args.analysis || paired) ? AbortSignal.any([signal, AbortSignal.timeout(15000)]) : signal;
          const reply = await backend.routeTurn(t, deadline, adapter, { threshold, review: paired || arm === "C" || multi, analysis, trace: trace => {
            result.fields = trace.first;
            result.first = trace.first?.purpose.choice;
            result.confidence = trace.first?.purpose.confidence;
            result.final = trace.finalPurpose;
            result.reason = trace.reason;
            result.operation = trace.finalOperation;
            if (!live && !paired) result.simulated = trace.calls;
          } });
          if (enabled) changes = reply.conditions;
          if (args.analysis) result.toolCalls = reply.analysis?.reads.length ?? (reply.tool ? 1 : 0);
          if (multi && reply.choice !== "clarify" && !reply.analysis) {
            result.reason = "skippedAnalysis";
            throw Error("Skipped analysis");
          }
          return reply;
        }, multi, { enabled, input: t => { input = backend.turn.parse(t); } });
        result.local = completed.local;
        result.answer = completed.answer;
        if (paired) {
          result.filled = completed.filled;
          result.final = completed.localPurpose ?? result.final ?? input?.purpose;
          if (completed.local) result.reason = "local";
          // A local clarification still has independent, uncommitted operands.
          if (enabled && input?.conditions) {
            if (completed.local) changes = input.conditions.map(s => ({ field: s.field, op: s.op, id: s.candidates[0]?.id }));
            result.choices = projectChoices(input, changes);
          }
        } else if (completed.local) result.final = completed.localPurpose;
      } catch {
        result.reason = exhausted ? "budget" : result.reason ?? "failed";
      }
      result.durationMs = performance.now() - start;
      result.reservedJPY = (charged?.usedJPY ?? 0) - before;
      // Never repeat a refused or timed-out initial call. Only probe a genuinely
      // skipped one, after measuring the route, and never feed it into the answer.
      if (paired && input && !exhausted && !(live ? calls : result.simulated).decide) {
        const beforeProbe = charged?.usedJPY ?? 0;
        if (charged && !charged.reserve("decide")) exhausted = true;
        else {
          result.probe = { calls: Number(live), simulated: Number(!live),
            reservedJPY: (charged?.usedJPY ?? 0) - beforeProbe };
          try {
            const adapter = models ?? fixedAdapter(current, backend, input, arm, low, paired);
            const first = await adapter.decide(input, AbortSignal.timeout(15000));
            result.first = first.purpose.choice;
            result.confidence = first.purpose.confidence;
          } catch {
            result.probe.failed = true;
          }
        }
      }
      appendFileSync(join(output, "results.jsonl"), JSON.stringify({ arm, ...result }) + "\n");
      // Keep attempts billed before exhaustion, but never count a row that
      // could not even start. Incomplete runs cannot satisfy the release gate.
      if (!exhausted || (paired && result.reservedJPY > 0)) observations[arm].push(result);
      if (exhausted) break;
    }
    if (exhausted) break;
  }
  const summaries = {};
  for (const arm of arms) {
    const records = observations[arm];
    const report = score(arm, rows, records, threshold, live && !exhausted);
    if (paired) console.log(arm, "map", report.exact.correct + "/" + report.exact.total,
      live ? "calls" : "simulated", live ? report.calls : report.simulated,
      "separate initial probes", live ? report.probe.calls : report.probe.simulated);
    if (args.analysis) {
      report.simulatedInferences = records.reduce((n, r) => n + (r.simulated?.analyze ?? 0), 0);
      report.reads = records.reduce((n, r) => n + (r.toolCalls ?? 0), 0);
      report.failureStages = {};
      for (const r of records) if (report.failureIds.task?.includes(r.id)) {
        const stage = r.answer ? "answer" : r.reason ?? "failed";
        report.failureStages[stage] = (report.failureStages[stage] ?? 0) + 1;
      }
    }
    summaries[arm] = report;
    console.log(arm, "task", report.task.correct + "/" + report.task.total,
      live && report.initial ? "first " + report.initial.correct + "/" + report.initial.total : "", "skipped", report.skipped);
  }
  write("summary.json", { hash, mode: live ? "live" : "offline", exhausted, reservedJPY: charged?.usedJPY ?? 0,
    ...(paired && { billedJPY: live ? null : 0 }), summaries });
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
