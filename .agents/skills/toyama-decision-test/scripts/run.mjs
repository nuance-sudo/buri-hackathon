import { createRequire } from "node:module";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { scenarios, teamScenarios } from "./cases.mjs";
import { matches } from "./check.mjs";
import { readings } from "./readings.mjs";

const { values: options } = parseArgs({ options: {
  live: { type: "boolean" }, team: { type: "boolean" }, case: { type: "string" }, list: { type: "boolean" },
} });
if (options.live && options.team) throw new Error("Select one mode");
const mode = options.team ? "team" : options.live ? "live" : "fixed";
const selected = (options.team ? teamScenarios : scenarios).filter(s => !options.case || s.id === options.case);
if (!selected.length) throw new Error("Unknown scenario");
if (options.list) {
  console.log(JSON.stringify({ mode, selected }, null, 2));
  process.exit(0);
}
const { reconcile, response: responseSchema } = await import(resolve("dist/conversation/contract.js"));
const { chromium, expect } = createRequire(resolve("tools/loop/package.json"))("@playwright/test");
const root = ".artifacts/conversation/decision";
await mkdir(root, { recursive: true });
const output = await mkdtemp(root + "/" + mode + "-");
console.log("Report", output + "/result.json");
const report = { mode, counter: options.team ? "confirmed-responses" : "attempts", started: new Date(), steps: [], posts: 0, decisions: 0, bedrock: 0 };
const save = () => writeFile(output + "/result.json", JSON.stringify(report, null, 2), { mode: 0o600 });
let stage = "startup", server, browser, page;
const data = readings();
let endpoint;

async function openLocal() {
  const { startLocalServer } = await import(resolve("dist/api/local-server.js"));
  const { loadConversation } = await import(resolve("tools/loop/conversation-fixture.mjs"));
  let conversation;
  if (options.live && selected.some(s => s.id === "model")) {
    stage = "dedicated-profile";
    const { liveModels, limitCalls } = await import(resolve("dist/conversation/models.js"));
    const models = await liveModels(process.env.CONVERSATION_PROFILE, process.env.OPENAI_SECRET_ARN ?? "",
      process.env.CONVERSATION_MODEL ?? "amazon.nova-lite-v1:0");
    function checkFixture(turn) {
      if (current?.group !== "model" || turn.text !== current.text || turn.phase !== phase ||
          turn.need !== current.need || JSON.stringify(turn.history) !== JSON.stringify(current.history)) {
        throw new Error("Non-fixture prompt");
      }
    }
    conversation = limitCalls({
      async decide(turn, signal) {
        checkFixture(turn);
        report.decisions++;
        return models.decide(turn, signal);
      },
      async analyze(turn, signal) {
        checkFixture(turn);
        report.bedrock++;
        return models.analyze(turn, signal);
      },
    }, 8, 3);
  }
  const local = await startLocalServer({
    sourceMode: "local-duckdb", provider: { getRepository() { throw new Error("Fixture only"); } },
  }, { webRoot: "apps/web/dist", conversation });
  server = local.server;
  stage = "fixture";
  endpoint = local.origin + "/conversation";
  await loadConversation(page, local.origin, { fullDay: true });
  await page.route("**/conversation", guard);
  return local.origin;
}

async function openTeam() {
  stage = "team-origin";
  const origin = process.env.TOYAMA_WEB_ORIGIN;
  if (!/^https:\/\/preview\.[a-z0-9]+\.amplifyapp\.com$/.test(origin)) throw new Error();
  const api = process.env.VITE_API_ORIGIN;
  const chat = process.env.VITE_CONVERSATION_ORIGIN;
  if (!/^https:\/\/[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com$/.test(api) ||
      !/^https:\/\/(?:[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com|[a-z0-9]+\.[a-z0-9]+\.lambda-web\.ap-northeast-1\.on\.aws)$/.test(chat)) throw new Error();
  endpoint = chat + "/conversation";
  await page.route("**/conversation", guard);
  page.on("response", res => { if (new URL(res.url()).origin === api) data.capture(res); });
  await page.goto(origin, { waitUntil: "domcontentloaded" });
  stage = "login";
  await page.getByRole("button", { name: /^(Cognito でログイン|ログインして地図を開く)$/ }).click();
  // Never send test credentials to a redirect target supplied by the page.
  const domain = "https://toyama-preview-" + new URL(origin).hostname.split(".")[1] + ".auth.ap-northeast-1.amazoncognito.com";
  await page.waitForURL(url => url.origin === domain);
  if (process.env.TOYAMA_TEST_USERNAME && process.env.TOYAMA_TEST_PASSWORD) {
    await page.locator("input[name=username]:visible").first().fill(process.env.TOYAMA_TEST_USERNAME);
    const password = page.locator("input[type=password]:visible").first();
    await password.fill(process.env.TOYAMA_TEST_PASSWORD);
    await password.press("Enter");
  } else console.log("Sign in to the approved preview in the browser.");
  await page.waitForURL(url => url.origin === origin, { timeout: 120000 });
  return origin;
}

let current, phase, blocked;
const calls = [];
async function guard(route) {
  const request = route.request();
  if (request.method() !== "POST") return route.fallback();
  let input;
  try { input = request.postDataJSON(); } catch { /* Reject malformed requests. */ }
  const key = current?.id + "/" + phase;
  if (request.url() !== endpoint || !current || current.need === "local" || input?.text !== current.text || input.phase !== phase ||
      input.need !== current.need || JSON.stringify(input.history) !== JSON.stringify(current.history) ||
      calls.some(c => c.key === key) || report.posts >= 8) {
    blocked = true;
    return route.abort();
  }
  report.posts++;
  const call = { key, phase, need: input.need, view: input.candidate.view };
  calls.push(call);
  current.result.calls.push(call);
  return route.fallback();
}

async function interact(step, history, action) {
  phase = action;
  stage = action + "-response";
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const before = calls.length;
  const response = step.need === "local" ? undefined : page.waitForResponse(r =>
    new URL(r.url()).pathname === "/conversation" && r.request().method() === "POST", { timeout: 25000 });
  const [res] = await Promise.all([response, action === "preview" ? field.fill(step.text) : field.press("Enter")]);
  if (res) {
    const call = calls[before];
    call.status = res.status();
    expect(call.status).toBe(200);
    const input = res.request().postDataJSON();
    stage = action + "-schema";
    const { provider, choice, agent, tool } = responseSchema.parse(await res.json());
    Object.assign(call, { provider, choice, route: reconcile(input, choice), agent, operation: tool?.operation });
    if (options.team) {
      if (provider === "decisions") report.decisions++;
      if (agent === "bedrock") report.bedrock++;
    }
    stage = action + "-decision";
    expect(provider).toBe(mode === "fixed" ? "fixed" : "decisions");
    expect(call.route).toBe(step.choice);
    expect(call.view).toBe(step.view ?? step.choice);
    if (choice !== call.route) console.log("Reconciled", call.key, choice, "->", call.route);
    stage = action + "-tool";
    const op = action === "submit" ? step.operation : undefined;
    expect(agent).toBe(op ? (mode === "fixed" ? "fixed" : "bedrock") : undefined);
    expect(tool).toEqual(op ? { name: "comparePlaces", operation: op } : undefined);
  }
  stage = action + "-ui";
  if (action === "preview") {
    await expect(page.locator(".msg-preview")).toBeVisible({ timeout: 30000 });
  } else {
    const last = page.locator(".msg-turn").last();
    await expect(last.locator(".msg-user")).toHaveText(step.text, { timeout: 30000 });
    stage = "baseline";
    const extra = options.team ? await data.expected(current.group, history.length) : [];
    stage = "answer";
    const answer = last.locator(".msg-answer");
    const visible = await answer.innerText();
    const checks = [...step.answer, ...extra];
    const missing = checks.flatMap((part, index) => matches(visible, part) ? [] : [index + 1]);
    if (missing.length) {
      current.result.missingChecks = missing;
      if (!options.team) Object.assign(current.result, { expected: checks, actual: visible.slice(0, 500) });
      throw new Error();
    }
    if (step.choice === "chart") await expect(answer.locator('[data-kind="chart"]')).toBeVisible();
    if (step.need === "local") await expect(page.locator(".msg-provider")).toHaveText("集計条件を指定");
  }
  stage = action + "-count";
  expect(blocked).toBeFalsy();
  expect(calls.length - before).toBe(step.need === "local" ? 0 : 1);
}

try {
  stage = "chromium";
  browser = await chromium.launch({
    headless: !options.team || !!(process.env.TOYAMA_TEST_USERNAME && process.env.TOYAMA_TEST_PASSWORD),
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    env: Object.fromEntries(Object.entries(process.env).filter(([k]) => ["PATH","HOME","LANG","TZ","TMPDIR","DISPLAY","XAUTHORITY"].includes(k))),
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });
  page = await browser.newPage({ serviceWorkers: "block", locale: "ja-JP", timezoneId: "Asia/Tokyo" });
  page.setDefaultTimeout(60000);
  const origin = options.team ? await openTeam() : await openLocal();
  stage = "open-chat";
  await page.getByRole("button", { name: "まちの動き" }).click();
  expect(new URL(page.url()).origin).toBe(origin);
  for (const group of selected) {
    stage = "clear";
    if (report.steps.length) await page.getByRole("button", { name: "クリア", exact: true }).click();
    const history = [];
    for (const [i, step] of group.steps.entries()) {
      const result = {
        id: group.id + "-" + (i+1), expectedRoute: step.choice ?? "local",
        expectedOperation: step.operation, calls: [], passed: false,
      };
      current = { ...step, id: result.id, group: group.id, result, history: history.slice(-2) };
      report.steps.push(result);
      await interact(step, history, "preview");
      await interact(step, history, "submit");
      history.push(step.text);
      result.passed = true;
      console.log("PASS", result.id, step.need);
      await save();
    }
  }
  expect(blocked).toBeFalsy();
  if (mode !== "fixed") {
    stage = "model-count";
    expect(report.decisions).toBe(report.posts);
    expect(report.bedrock).toBe(selected.flatMap(s => s.steps).filter(s => s.operation).length);
  }
  report.passed = true;
} catch {
  report.passed = false;
  report.failedAt = blocked ? "unexpected-post" : stage;
  console.error("FAIL", current?.id, report.failedAt);
  process.exitCode = 1;
} finally {
  if (options.team && page && !page.isClosed()) {
    const logout = page.getByRole("button", { name: "ログアウト" });
    if (await logout.isVisible().catch(() => false)) await logout.click({ timeout: 5000 }).catch(() => {});
  }
  await browser?.close();
  server?.close();
  await save();
  console.log({ mode, posts: report.posts, decisions: report.decisions, bedrock: report.bedrock });
}
