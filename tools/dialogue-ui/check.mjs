// Exercises the actual panel, including the exact request body generated from
// preceding UI turns. This is a scripted transport test, not a model score.
import "./build.mjs";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { pathToFileURL } from "node:url";
import { cases } from "../b45/cases.mjs";

const { chromium } = createRequire(new URL("../loop/package.json", import.meta.url))("@playwright/test");
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const page = await browser.newPage({ viewport: { width: 1120, height: 820 }, offline: true });
page.setDefaultTimeout(15000);
const failures = [];
page.on("pageerror", err => failures.push(String(err)));
page.on("request", req => { if (!req.url().startsWith("file:")) failures.push(req.url()); });
const demo = pathToFileURL("walkthrough/kanburi-b45.html").href;
const state = () => page.locator("#selection").evaluate(el => JSON.parse(el.dataset.state));
const calls = () => page.evaluate(() => window.b45Calls);
const chosen = () => page.locator(".msg-turn").last().getAttribute("data-b45");
const reset = () => page.locator("#reset").click();
async function submit(text, id) {
  if (id) await page.evaluate(value => { window.nextMockId = value; }, id);
  const field = page.getByLabel("メッセージ", { exact: true });
  await field.fill(text);
  await field.press("Enter");
}
async function result(id) {
  await page.waitForFunction(expected =>
    document.querySelector(".msg-alert") || document.querySelector(".msg-turn:last-child")?.dataset.b45 === expected, id);
  assert.equal(await page.locator(".msg-alert").count(), 0, await page.locator(".msg-alert").allInnerTexts().then(a => a.join()));
  assert.equal(await chosen(), id);
}

const finalStates = [
  ["09,17", "2026-06-14", null, true], ["20,26"], ["11,09"], ["01,04"], ["20", "2026-06-13", 2],
  ["17,19"], ["12,09", "2026-06-12", 3],
];
async function replay(mode, click) {
  let total = 0;
  await page.goto(demo + "?dialogue=" + mode);
  await page.locator('[data-mode="' + mode + '"][aria-pressed=true]').waitFor();
  for (let g = 1; g <= finalStates.length; g++) {
    await page.selectOption("#case", String(g));
    const group = cases.filter(c => c.group === g);
    for (const c of group) {
      const before = await state();
      const local = click && c.body.pending;
      if (local) await page.locator('[data-choice="' + c.id + '"]').click();
      else if (click) await page.locator("#steps button:enabled").click();
      else await submit(c.text);
      await result(c.id);
      const after = await state();
      const readonly = c.id.startsWith("ask:") || ["reason", "event"].includes(c.id);
      if (readonly) assert.deepEqual(after, before);
      else assert.equal(after.revision, before.revision + 1);
      if (c.id.startsWith("ask:"))
        assert.equal(await page.locator(".b45-prompt").count(), mode === "b5" ? 1 : 0);
      if (c.id === "reason") assert.match(await page.locator(".msg-answer").last().innerText(), /原因は断定できません/);
      if (c.id === "event") assert.match(await page.locator(".msg-answer").last().innerText(), /架空/);
      if (c.body.pending && !local) assert.equal(await page.locator(".b45-prompt").count(), 0);
      if (!local) assert.deepEqual((await calls()).at(-1), c.body);
    }
    const requests = await calls();
    assert.equal(requests.length, group.filter(c => !(click && c.body.pending)).length);
    total += requests.length;
    const [places, date = "2026-06-13", age = null, forecast = false] = finalStates[g - 1];
    const actual = await state();
    assert.deepEqual([actual.places.join(","), actual.date, actual.hour, actual.age, actual.forecast], [places, date, 11, age, forecast]);
    assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false);
  }
  assert.equal(total, click ? 28 : 30);
  console.log(mode, click ? "buttons" : "text", "7/7 scripted flows,", total, "mock requests");
}
try {
  await replay("b4", false);
  await replay("b5", false);
  await page.setViewportSize({ width: 390, height: 840 });
  await replay("b5", true);
  await reset();
  const initial = await state();
  await submit("どこだっけ", "ask:place");
  await result("ask:place");
  await page.locator(".b45-prompt select").selectOption("show:09");
  await page.locator(".b45-prompt button[type=submit]").click();
  await result("show:09");
  await submit("比べたい", "ask:partner");
  await result("ask:partner");
  await page.locator(".b45-prompt select").selectOption("pair:17:09");
  await page.locator(".b45-prompt button[type=submit]").click();
  await result("pair:17:09");
  assert.deepEqual((await state()).places, ["17", "09"]);
  assert.equal((await calls()).length, 2);
  await reset();
  await submit("駅の北側は", "ask:north");
  await result("ask:north");
  await page.getByText("取り消す", { exact: true }).click();
  assert.equal(await page.locator(".msg-turn").count(), 0);
  assert.deepEqual(await state(), initial);
  // Simulate a late provider that ignores cancellation. Typing must
  // invalidate the pending turn, including the UI and its action menu.
  await page.evaluate(() => {
    const original = window.fetch;
    window.fetch = async (...args) => {
      window.fetch = original;
      const reply = await original(...args);
      await new Promise(resolve => { window.releaseReply = resolve; });
      return reply;
    };
  });
  await submit("中央通り", "show:20");
  await page.waitForFunction(() => !!window.releaseReply);
  const field = page.getByLabel("メッセージ", { exact: true });
  await field.fill("訂正中");
  await page.evaluate(() => {
    window.releaseReply();
    return new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())));
  });
  assert.equal(await field.inputValue(), "訂正中");
  assert.equal(await page.locator(".msg-turn").count(), 0);
  assert.deepEqual(await state(), initial);
  await submit("対象外です", "none");
  await result("none");
  assert.deepEqual(await state(), initial);
  await submit("未指定の地点", "show:27");
  await page.locator(".msg-alert").waitFor();
  assert.deepEqual(await state(), initial);
  await reset();
  await submit("中央通りの13時を見せて", "standard");
  await result("standard");
  assert.equal((await calls()).length, 1);
  assert.deepEqual((await state()).places, ["20"]);
  assert.equal((await state()).hour, 13);
  await submit("前日にして", "previous");
  await result("previous");
  const yesterday = await state();
  await submit("その日のイベントは", "event");
  await result("event");
  assert.match(await page.locator(".msg-answer").last().innerText(), /開催の有無.*判断できません/);
  assert.deepEqual(await state(), yesterday);
  await page.locator('[data-mode="b4"]').click();
  await page.locator('[data-mode="b4"][aria-pressed=true]').waitFor();
  assert.equal(await page.locator(".msg-turn").count(), 0);
  assert.deepEqual(failures, []);
  console.log("Place, partner, cancel, late reply, unsupported, invalid ID, local fallback and switch OK. No external requests.");
} catch (e) {
  console.error(failures, (await page.locator("body").innerText()).slice(-660));
  throw e;
} finally {
  await browser.close();
}
