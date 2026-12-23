import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual, parseArgs } from "node:util";
import { liveActor, observation, styles } from "./actor.mjs";
import { ask, launch, nextBase, observe, open, perform, screen } from "./browser.mjs";
import { saveLastFrame } from "./evidence.mjs";
import { fixed, judge, role, tasks } from "./cases.mjs";
import { extractionCases, pairedSchedule, summarizeExtraction } from "./extraction.mjs";
import { generate } from "./generated.mjs";
import { assess, fixedScore, mapMatches, matches, summarize } from "./score.mjs";

const { values } = parseArgs({ options: {
  actor: { type: "string", default: "mock" }, trials: { type: "string" },
  limit: { type: "string", default: "15" }, width: { type: "string", default: "1280" },
  suite: { type: "string" }, family: { type: "string", default: "all" },
  purpose: { type: "string" }, style: { type: "string", default: "rotate" },
  seed: { type: "string", default: "153" },
  extraction: { type: "boolean" }, freeze: { type: "boolean" }, lock: { type: "string" },
} });
const { actor, family, style, purpose, extraction = false, freeze = false, lock } = values;
const suite = values.suite ?? (extraction ? "free" : "all");
const seed = Number(values.seed);
const styleNames = Object.keys(styles);
const trials = Number(values.trials ?? (extraction ? 5 : 3)), limit = Number(values.limit), width = Number(values.width);
if (!["all", "regression", "generated"].includes(family) || !["rotate", "all", ...styleNames].includes(style) ||
  !/^\d+$/.test(values.seed) || seed > 0xffffffff || !["live", "mock"].includes(actor) || !["free", "fixed", "all"].includes(suite) ||
  ![trials, limit, width].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Invalid scenario options");
const generated = generate(seed);
const familyOf = scenario => scenario.family ?? "regression";
const selected = scenario => (family === "all" || family === familyOf(scenario)) &&
  (!purpose || purpose === (scenario.purpose ?? scenario.id));
if (extraction && (style === "all" || suite === "all"))
  throw Error("Use --suite fixed or --suite free and --style rotate or a single style for extraction");
if (!extraction && (freeze || lock)) throw Error("Freeze and lock require --extraction");
if (extraction && actor === "live" && !freeze && !lock) throw Error("Approved manifest required");
const comparisonCases = extraction ? extractionCases(seed) : null;
const fixedCases = suite === "free" ? [] : (comparisonCases?.fixed ?? [...fixed, ...generated.fixed]).filter(selected);
const freeCases = suite === "fixed" ? [] : (comparisonCases?.free ?? [...generated.free, ...tasks]).filter(selected);
if (!fixedCases.length && !freeCases.length) throw Error("No matching scenarios");
if (!extraction && [...fixedCases, ...freeCases].some(s => familyOf(s) === "regression")) {
  console.warn("[deprecated] regression は試食・下見などの回帰専用です。一般操作の評価には generated を使ってください。\n" +
    "npm run conversation:scenarios -- --family generated --trials 1");
}
const config = { actor, suite, family, purpose, style, seed, trials, limit, width, height: 800,
  fixture: { regression: "fixture-1", generated: "generated-1" },
  time: "2026-06-13T12:00:00+09:00", analysis: "fixed", model: actor === "live" ? "jp.amazon.nova-2-lite-v1:0" : null,
  ...(extraction && { comparison: ["A", "B"], fixedIds: fixedCases.map(s => s.id), freeIds: freeCases.map(s => s.id),
    schedule: suite === "fixed" ? "paired-fixed" : "alternating" }) };
const execution = extraction ? await (await import("../conversation-eval/extraction.mjs")).createTrial({
  stage: suite === "fixed" ? "regression" : "actor", live: actor === "live", freeze, lock, config,
}) : null;
if (freeze) process.exit(0);
mkdirSync(".artifacts/conversation", { recursive: true });
const dir = mkdtempSync(".artifacts/conversation/scenarios-");
console.log(dir, config);
const save = (name, data) => writeFileSync(dir + "/" + name + ".json", JSON.stringify(data, null, 2));
const rows = [];

async function runFixed(page, scenario, row, events) {
  let before = row.initial;
  for (const step of scenario.steps) {
    if (step.before === "clear") await page.getByRole("button", { name: "クリア", exact: true }).click();
    if (step.before === "previous-hour") await page.getByLabel("地図の時刻", { exact: true }).press("ArrowLeft");
    if (step.before) before = await observe(page);
    const started = performance.now();
    const start = events.length;
    const draft = await ask(page, step.text, step.cancel);
    const after = await observe(page);
    let cancelled, adjusted;
    const sent = events.length;
    if (step.selectHour || step.choose) {
      const name = step.choose ?? step.selectHour + "時台を表示";
      const target = page.locator(".msg-answer").last().getByRole("button", { name, exact: true });
      if (await target.isVisible()) {
        await target.click();
        adjusted = await observe(page);
      }
    }
    if (step.cancel && after.card === "clarification") {
      await page.getByRole("button", { name: "キャンセル", exact: true }).click();
      cancelled = await observe(page);
    }
    const calls = events.slice(start);
    const previous = row.scores.at(-1);
    if (previous) {
      const base = calls.find(e => e.input?.phase === "submit")?.input.base;
      previous.next = step.before || ((step.local || previous.expectedIntent === "clarify") && !base) ? null : matches(base, previous.nextState ?? previous.state);
    }
    row.steps.push({ action: "ask", value: step.text, events: calls, draft, after, cancelled, adjusted, elapsedMs: performance.now() - started });
    const score = fixedScore(step, before, after, calls, cancelled);
    if (step.resetHistory) {
      const submitted = calls.find(e => e.input?.phase === "submit");
      score.conditions &&= !!submitted && submitted.input.history?.length === 0 &&
        matches(submitted.input.base, { date: "2026-06-13", hour: 11, age: null, metric: "hour", places: ["17", "20"] });
    }
    if (draft) score.conditions &&= mapMatches(draft.map, step.state);
    if (step.selectHour) {
      score.nextState = { ...step.state, hour: step.selectHour };
      score.conditions &&= !!adjusted && mapMatches(adjusted.map, score.nextState) && events.length === sent;
    }
    if (step.choose) {
      score.display &&= !!adjusted && step.checkChoice(adjusted.text);
      score.conditions &&= !!adjusted && mapMatches(adjusted.map, step.state) && events.length === sent;
    }
    row.scores.push(score);
    before = cancelled ?? adjusted ?? after;
  }
}

async function runFree(page, scenario, row, events, index) {
  const script = scenario.scripts[index % scenario.scripts.length];
  let feedback;
  let asked = false;
  let usedUI = false;
  let manualSinceDecision = false;
  let phase = 0;
  let simulator;
  if (actor === "live") {
    try { simulator = liveActor(extraction ? process.env.CONVERSATION_PROFILE : undefined); }
    catch (error) { error.name = "ActorError"; throw error; }
  }
  try {
    for (let i = 0; i < limit; i++) {
      const input = observation(row.role, scenario.goals[phase], await screen(page), limit - i, feedback);
      feedback = undefined;
      if (simulator && execution) for (let call = 0; call < 3; call++) execution.reserve("actor");
      const command = simulator ? await simulator.next(input).catch(error => { error.name = "ActorError"; throw error; }) : { ...script[i] };
      if (!simulator && command.label) command.id = input.screen.controls.find(c => c.label === command.label)?.id;
      const step = { input, command };
      row.steps.push(step);
      console.log(row.id, i + 1, command.action, command.value ?? command.decision ?? command.id);
      if (command.action === "quit") return "quit";
      if (simulator && row.style === "conversation" && !asked && command.action !== "ask") {
        feedback = "まだ質問が送られていません。まず自分の言葉で質問してください。";
        step.rejected = true;
        continue;
      }
      if (command.action === "finish") {
        const after = step.after = await observe(page);
        const score = scenario.expectations
          ? assess(scenario.expectations[phase], after, command.decision, usedUI)
          : judge(scenario.id, phase, after, command.decision);
        phase++;
        usedUI = false;
        manualSinceDecision = false;
        row.scores.push({ ...score, next: null });
        if (phase === scenario.goals.length) return;
        continue;
      }
      const started = performance.now();
      const start = events.length;
      const beforeAsk = extraction && command.action === "ask" ? await observe(page) : null;
      step.operation = await perform(page, command, input.screen.controls);
      if (step.operation.ok) {
        usedUI = command.action !== "ask";
        if (usedUI) manualSinceDecision = true;
      }
      step.after = await observe(page);
      step.events = events.slice(start);
      step.elapsedMs = performance.now() - started;
      if (beforeAsk && (step.after.meta === "確認" || step.after.card === "clarification")) {
        step.clarification = true;
        step.changedOnClarification = !isDeepStrictEqual(beforeAsk.map, step.after.map);
      }
      if (phase && row.scores.at(-1).next === null) {
        const submit = step.events.find(e => e.input?.phase === "submit");
        if (submit) {
          const candidate = submit.input.base;
          row.scores.at(-1).next = manualSinceDecision && beforeAsk && candidate
            ? mapMatches(beforeAsk.map, candidate)
            : matches(candidate, row.scores.at(-1).state);
        }
      }
      if (step.after.card) row.offered = true;
      if (step.operation.card && step.after.card === "proportion" && command.action === "fill") {
        step.local = step.events.length === 0;
        step.operation.ok &&= step.local && step.after.text.includes(command.value + "%");
      }
      if (!step.operation.ok) feedback = step.operation.feedback ?? "操作を実行できませんでした。現在の画面を確認してください。";
      if (command.action === "ask" && step.operation.ok) asked = true;
      if (events.some(e => e.error)) return "app-error";
    }
    return "limit";
  } finally { simulator?.close(); }
}

async function trial(browser, scenario, index, selectedStyle, arm) {
  const type = scenario.steps ? "fixed" : "free";
  const persona = scenario.family === "generated" ? "富山市の人通りを調べている利用者" : role;
  const pair = [scenario.id, selectedStyle, index + 1].filter(Boolean).join("-");
  const row = { ratioTask: scenario.ratioTask, id: arm ? pair + "-" + arm : pair,
    ...(arm && { arm, pair }),
    type, family: familyOf(scenario), purpose: scenario.purpose ?? scenario.id,
    style: selectedStyle, role: selectedStyle && selectedStyle !== "scripted" ? persona + "\n" + styles[selectedStyle] : persona,
    steps: [], scores: [], events: [] };
  const startUsage = execution?.usage();
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width, height: 800 },
    timezoneId: "Asia/Tokyo", locale: "ja-JP" });
  let page;
  try {
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await open(context, scenario, row.events, arm ? { arm, trial: execution } : undefined);
    for (const value of scenario.setup) {
      await ask(page, value);
      (row.setup ??= []).push({ value, after: await observe(page) });
    }
    row.initial = await observe(page);
    row.offered = !!row.initial.card;
    if (scenario.initial && !scenario.initial(row.initial)) throw Error("Unexpected initial answer");
    row.status = type === "fixed" ? await runFixed(page, scenario, row, row.events)
      : await runFree(page, scenario, row, row.events, index);
    if (!row.status) {
      row.nextBase = await nextBase(page);
      const last = row.scores.at(-1);
      last.next = last.expectedIntent === "clarify" && !row.nextBase ? null : type === "free" && !row.nextBase && !row.steps.some(step =>
        step.events?.some(e => e.input?.phase === "submit")) ? null : matches(row.nextBase, last.state);
      row.status = row.scores.every(s => s.display && s.conditions && s.next !== false &&
        (type === "fixed" ? s.intent && s.delegation : s.decision)) &&
        row.steps.every(s => s.local !== false) ? "passed" : "failed";
    }
  } catch (error) {
    row.status = execution?.usage().exhausted || /budget/i.test(error.message) && extraction ? "budget" : page && error.name !== "ActorError" && !page.isClosed() ? "app-error" : "environment";
    row.error = error.message;
    console.error(row.error);
  } finally {
    if (execution?.usage().exhausted || row.events.some(e => e.budget)) row.status = "budget";
    else if (row.events.some(e => e.error)) row.status = "app-error";
    if (type === "fixed" && row.status === "app-error") {
      for (const step of scenario.steps.slice(row.scores.length))
        row.scores.push({ skill: step.skill ?? step.intent, text: step.text, expectedIntent: step.intent, required: !!step.delegate, untested: true });
    }
    if (startUsage) {
      const finalUsage = execution.usage();
      const difference = (after, before) => Object.fromEntries(Object.entries(after ?? {}).map(([key, value]) =>
        [key, value - (before?.[key] ?? 0)]));
      row.usage = { calls: difference(finalUsage.calls, startUsage.calls),
        simulated: difference(finalUsage.simulated, startUsage.simulated),
        reservedJPY: finalUsage.reservedJPY - startUsage.reservedJPY };
    }
    save(row.id, row);
    if (row.status !== "passed") {
      const path = dir + "/" + row.id;
      const shot = await page?.screenshot({ path: path + ".png", timeout: 15000 }).catch(() => null);
      await context.tracing.stop({ path: path + ".zip" });
      if (!shot && !saveLastFrame(path)) console.warn(row.id, "No screenshot available");
    }
    await context.close();
  }
  rows.push(row);
  console.log(row.id, row.status);
  save("summary", { config, ...(extraction ? { ...summarizeExtraction(rows), usage: execution.usage(),
    planned: suite === "fixed" ? fixedCases.length * 2 : freeCases.length * trials * 2, attempted: rows.length } : summarize(rows)),
    outcomes: rows.map(({ id, status }) => ({ id, status })) });
}

const browser = await launch();
try {
  if (extraction) {
    const schedule = suite === "fixed"
      ? pairedSchedule(fixedCases, { trials: 1, actor: "mock", style: "rotate" }).map(item => ({ ...item, selectedStyle: undefined }))
      : pairedSchedule(freeCases, { trials, actor, style });
    for (const { scenario, index, selectedStyle, arm } of schedule) {
      await trial(browser, scenario, index, selectedStyle, arm);
      if (["environment", "budget"].includes(rows.at(-1).status)) break;
    }
    console.log({ ...summarizeExtraction(rows), usage: execution.usage(), planned: schedule.length, attempted: rows.length });
    if (rows.length !== schedule.length || rows.some(r => ["environment", "app-error", "budget"].includes(r.status) ||
      (actor === "mock" && r.status !== "passed"))) process.exitCode = 1;
  } else {
  for (const scenario of fixedCases) await trial(browser, scenario, 0);
  if (suite !== "fixed") for (let i = 0; i < trials; i++) {
    for (const task of freeCases) {
      const rotation = (generated.free.indexOf(task) + i + styleNames.length) % styleNames.length;
      const assignment = task.family === "generated" ? styleNames[rotation] : "mixed";
      const modes = actor === "mock" ? ["scripted"] : style === "all" ? styleNames : [style === "rotate" ? assignment : style];
      for (const mode of modes) {
        await trial(browser, task, i, mode);
        if (rows.at(-1).status === "environment") break;
      }
      if (rows.at(-1).status === "environment") break;
    }
    if (rows.some(r => r.status === "environment")) break;
  }
  console.log(summarize(rows));
  if (rows.some(r => ["environment", "app-error"].includes(r.status) ||
    (actor === "mock" && r.type === "free" && r.status !== "passed"))) process.exitCode = 1;
  }
} finally { await browser.close(); }
