import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { liveActor, observation, styles } from "./actor.mjs";
import { ask, launch, nextBase, observe, open, perform, screen } from "./browser.mjs";
import { saveLastFrame } from "./evidence.mjs";
import { fixed, judge, role, tasks } from "./cases.mjs";
import { generate } from "./generated.mjs";
import { assess, fixedScore, mapMatches, matches, summarize } from "./score.mjs";

const { values } = parseArgs({ options: {
  actor: { type: "string", default: "mock" }, trials: { type: "string", default: "3" },
  limit: { type: "string", default: "15" }, width: { type: "string", default: "1280" },
  suite: { type: "string", default: "all" }, family: { type: "string", default: "all" },
  purpose: { type: "string" }, style: { type: "string", default: "rotate" },
  seed: { type: "string", default: "153" },
} });
const { actor, suite, family, style, purpose } = values;
const seed = Number(values.seed);
const styleNames = Object.keys(styles);
const trials = Number(values.trials), limit = Number(values.limit), width = Number(values.width);
if (!["all", "regression", "generated"].includes(family) || !["rotate", "all", ...styleNames].includes(style) ||
  !/^\d+$/.test(values.seed) || seed > 0xffffffff || !["live", "mock"].includes(actor) || !["free", "fixed", "all"].includes(suite) ||
  ![trials, limit, width].every(n => Number.isSafeInteger(n) && n > 0)) throw Error("Invalid scenario options");
const generated = generate(seed);
const selected = scenario => (family === "all" || family === (scenario.family ?? "regression")) &&
  (!purpose || purpose === (scenario.purpose ?? scenario.id));
const fixedCases = suite === "free" ? [] : [...fixed, ...generated.fixed].filter(selected);
const freeCases = suite === "fixed" ? [] : [...generated.free, ...tasks].filter(selected);
if (!fixedCases.length && !freeCases.length) throw Error("No matching scenarios");
const config = { actor, suite, family, purpose, style, seed, trials, limit, width, height: 800,
  fixture: { regression: "fixture-1", generated: "generated-1" },
  time: "2026-06-13T12:00:00+09:00", analysis: "fixed", model: actor === "live" ? "jp.amazon.nova-2-lite-v1:0" : null };
mkdirSync(".artifacts/conversation", { recursive: true });
const dir = mkdtempSync(".artifacts/conversation/scenarios-");
console.log(dir, config);
const save = (name, data) => writeFileSync(dir + "/" + name + ".json", JSON.stringify(data, null, 2));
const rows = [];

async function runFixed(page, scenario, row, events) {
  let before = row.initial;
  for (const step of scenario.steps) {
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
      previous.next = step.local && !base ? null : matches(base, previous.nextState ?? previous.state);
    }
    row.steps.push({ action: "ask", value: step.text, events: calls, draft, after, cancelled, adjusted });
    const score = fixedScore(step, before, after, calls, cancelled);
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
    before = cancelled ?? after;
  }
}

async function runFree(page, scenario, row, events, index) {
  const script = scenario.scripts[index % scenario.scripts.length];
  let feedback;
  let asked = false;
  let usedUI = false;
  let phase = 0;
  let simulator;
  if (actor === "live") {
    try { simulator = liveActor(); }
    catch (error) { error.name = "ActorError"; throw error; }
  }
  try {
    for (let i = 0; i < limit; i++) {
      const input = observation(row.role, scenario.goals[phase], await screen(page), limit - i, feedback);
      feedback = undefined;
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
        row.scores.push({ ...score, next: null });
        if (phase === scenario.goals.length) return;
        continue;
      }
      const start = events.length;
      step.operation = await perform(page, command, input.screen.controls);
      if (step.operation.ok) usedUI = command.action !== "ask";
      step.after = await observe(page);
      step.events = events.slice(start);
      if (phase && row.scores.at(-1).next === null) {
        const submit = step.events.find(e => e.input?.phase === "submit");
        if (submit) row.scores.at(-1).next = matches(submit.input.base, row.scores.at(-1).state);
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

async function trial(browser, scenario, index, selectedStyle) {
  const type = scenario.steps ? "fixed" : "free";
  const persona = scenario.family === "generated" ? "富山市の人通りを調べている利用者" : role;
  const row = { ratioTask: scenario.ratioTask, id: [scenario.id, selectedStyle, index + 1].filter(Boolean).join("-"),
    type, family: scenario.family ?? "regression", purpose: scenario.purpose ?? scenario.id,
    style: selectedStyle, role: selectedStyle && selectedStyle !== "scripted" ? persona + "\n" + styles[selectedStyle] : persona,
    steps: [], scores: [], events: [] };
  const context = await browser.newContext({ serviceWorkers: "block", viewport: { width, height: 800 },
    timezoneId: "Asia/Tokyo", locale: "ja-JP" });
  let page;
  try {
    await context.tracing.start({ screenshots: true, snapshots: true });
    page = await open(context, scenario, row.events);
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
      last.next = type === "free" && !row.nextBase && !row.steps.some(step =>
        step.events?.some(e => e.input?.phase === "submit")) ? null : matches(row.nextBase, last.state);
      row.status = row.scores.every(s => s.display && s.conditions && s.next !== false &&
        (type === "fixed" ? s.intent && s.delegation : s.decision)) &&
        row.steps.every(s => s.local !== false) ? "passed" : "failed";
    }
  } catch (error) {
    row.status = page && error.name !== "ActorError" && !page.isClosed() ? "app-error" : "environment";
    row.error = error.message;
    console.error(row.error);
  } finally {
    if (row.events.some(e => e.error)) row.status = "app-error";
    if (type === "fixed" && row.status === "app-error") {
      for (const step of scenario.steps.slice(row.scores.length))
        row.scores.push({ skill: step.skill ?? step.intent, text: step.text, expectedIntent: step.intent, required: !!step.delegate, untested: true });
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
  save("summary", { config, ...summarize(rows), outcomes: rows.map(({ id, status }) => ({ id, status })) });
}

const browser = await launch();
try {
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
} finally { await browser.close(); }
