import { createRequire } from "node:module";
import { resolve } from "node:path";
import { loadConversation } from "../loop/conversation-fixture.mjs";
import { turn } from "../../dist/conversation/contract.js";
import { routeTurn } from "../../dist/conversation/router.js";

const { chromium, expect } = createRequire(new URL("../loop/package.json", import.meta.url))("@playwright/test");
export const launch = () => chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});

export async function open(context, scenario, events, comparison) {
  const page = await context.newPage();
  page.setDefaultTimeout(comparison ? 90000 : 20000);
  if (comparison?.arm === "B") await page.addInitScript(() => { globalThis.__spanTrial = true; });
  await page.clock.setFixedTime(new Date("2026-06-13T12:00:00+09:00"));
  page.on("pageerror", error => events.push({ error: error.message }));
  // The fixture handles all data and blocks other origins. No listening socket.
  const origin = "http://127.0.0.1:8080";
  async function passthrough(route) {
    const request = route.request();
    const { pathname } = new URL(request.url());
    if (pathname === "/" || /^\/assets\/[\w.-]+$/.test(pathname))
      return route.fulfill({ path: resolve(comparison ? ".artifacts/extraction-web" : "apps/web/dist", pathname === "/" ? "index.html" : pathname.slice(1)) });
    if (pathname !== "/conversation") return route.abort();
    try {
      const t = turn.parse(request.postDataJSON());
      const { sample, ...input } = t;
      const event = { input, delegated: [] };
      if (comparison) Object.assign(event, { arm: comparison.arm, path: "conversation" });
      events.push(event);
      const started = performance.now();
      const json = comparison ? await comparison.trial.route(t, event, comparison.arm) : await routeTurn(t, AbortSignal.timeout(5000), undefined, {
        analysis: "fixed", trace: trace => event.trace = trace,
        onAnalysis: value => event.delegated.push(value),
      });
      event.elapsedMs = performance.now() - started;
      event.reply = json;
      await route.fulfill({ json });
    } catch (error) {
      events.push({ error: error.message, budget: /budget/i.test(error.message) });
      await route.fulfill({ status: 500, json: {} });
    }
  }
  page.on("request", request => {
    const { pathname, search } = new URL(request.url());
    if (request.resourceType() === "fetch" && pathname !== "/conversation" && pathname !== "/extraction" && !pathname.startsWith("/assets/"))
      events.push({ fetch: pathname + search });
  });
  await loadConversation(page, origin, {
    extraDates: scenario.extraDates, fullDay: true, passthrough, siteNames: scenario.siteNames, forecastValue: scenario.forecastValue,
    adjustCount: scenario.adjustCount ?? (row => scenario.weekly && row.locationId === "20" && row.hourJst === 13
      ? { ...row, passingCount: row.observedDateJst === "2026-06-13" ? 298 : 253 } : row),
  });
  if (comparison?.arm === "B") await page.route(origin + "/extraction", async route => {
    const request = route.request();
    if (request.method() !== "POST") return route.abort();
    const input = request.postDataJSON();
    const event = { input: { ...input, phase: "submit" }, delegated: [], arm: "B", path: "extraction" };
    events.push(event);
    const started = performance.now();
    try {
      const json = await comparison.trial.extract(input, event);
      event.reply = json;
      await route.fulfill({ json });
    } catch (error) {
      events.push({ error: error.message, budget: /budget/i.test(error.message) });
      await route.fulfill({ status: 500, json: {} });
    } finally { event.elapsedMs = performance.now() - started; }
  });
  await page.getByRole("button", { name: "まちの動き", exact: true }).click();
  await field(page).waitFor();
  return page;
}

const field = page => page.getByRole("textbox", { name: "メッセージ" });
export async function ask(page, value, preview = false) {
  await field(page).fill(value);
  let draft;
  if (preview) {
    await page.locator(".msg-preview").waitFor();
    draft = await observe(page);
  }
  await field(page).press("Enter");
  await expect(page.locator(".msg-turn .msg-user").last()).toHaveText(value, { timeout: 10000 });
  return draft;
}

export async function observe(page) {
  await page.locator(".msg-status,.msg-fishing").first().waitFor({ state: "hidden" });
  return page.evaluate(() => {
    const last = [...document.querySelectorAll(".msg-turn")].at(-1);
    const visible = last?.checkVisibility({ visibilityProperty: true });
    const answer = visible ? last.querySelector(".msg-answer") : null;
    const map = {
      forecast: document.querySelector('[aria-label="データの種類"]')?.value === "forecast",
      date: document.querySelector('[aria-label="表示日"]')?.value,
      hour: document.querySelector(".simple-time input")?.value,
      pins: [...document.querySelectorAll("[data-location][data-lp]")].map(pin =>
        [pin.dataset.location, pin.dataset.lp, pin.getAttribute("aria-label")]),
    };
    return {
      map, mode: last?.dataset.route, meta: answer?.querySelector(".msg-meta")?.innerText,
      text: answer?.innerText ?? "", card: answer?.querySelector("[data-kind]")?.dataset.kind ??
        (answer?.querySelector(".series-display") ? "series" : undefined),
    };
  });
}

// Keep private DOM markers and scoring evidence out of the actor's input.
export async function screen(page) {
  return page.evaluate(() => {
    document.querySelectorAll("[data-actor-id]").forEach(el => delete el.dataset.actorId);
    const visible = el => el.checkVisibility({ visibilityProperty: true, opacityProperty: true }) &&
      !el.closest('[inert],[aria-hidden="true"]');
    const controls = [];
    for (const el of document.querySelectorAll('button,input,select,textarea,summary,[role="button"]')) {
      if (!visible(el) || el.disabled || el.matches('[aria-disabled="true"]')) continue;
      const label = el.getAttribute("aria-label") || el.labels?.[0]?.innerText || el.innerText || el.title;
      if (!label) continue;
      const id = controls.length;
      const kind = el.matches("select") ? "select" : el.matches('textarea,input:not([type=checkbox],[type=radio],[type=range])')
        ? "fill" : "click";
      el.dataset.actorId = String(id);
      controls.push({ id, kind, label: label.trim(), value: el.selectedOptions?.[0]?.text ?? el.value ?? "",
        options: el.options && [...el.options].filter(o => !o.disabled).map(o => o.text) });
    }
    const text = [];
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.textContent.trim() && !node.parentElement.closest("select,script,style") && visible(node.parentElement))
        text.push(node.textContent.trim());
    }
    return { text: text.join(" ").slice(-3500), controls };
  });
}

export async function perform(page, input, controls) {
  if (input.action === "ask") {
    if (!await field(page).isVisible()) return { ok: false };
    await ask(page, input.value);
    return { ok: true };
  }
  const control = controls.find(c => c.id === input.id);
  if (!control) return { ok: false, feedback: "指定された操作対象は現在の画面にありません。" };
  if (control.kind !== input.action)
    return { ok: false, feedback: "操作できませんでした。「" + control.label + "」の種類は " + control.kind + " です。" };
  const target = page.locator('[data-actor-id="' + control.id + '"]');
  if (!await target.isVisible() || !await target.isEnabled()) return { ok: false };
  const card = await target.evaluate(el => !!el.closest(".msg-answer [data-kind], .msg-answer .series-display, .msg-answer .compare-controls"));
  try {
    if (input.action === "click") await target.click({ timeout: 3000 });
    if (input.action === "fill") {
      const allowed = await target.evaluate((el, value) => {
        const copy = el.cloneNode();
        copy.value = value;
        return copy.value === value && copy.checkValidity();
      }, input.value);
      if (!allowed) return { ok: false, card };
      await target.fill(input.value, { timeout: 3000 });
    }
    if (input.action === "select") {
      if (!control.options.includes(input.value)) return { ok: false, card, feedback: "指定された値は現在の選択肢にありません。" };
      await target.selectOption({ label: input.value }, { timeout: 3000 });
    }
    return { ok: true, card };
  } catch (error) {
    if (error.name === "TimeoutError") return { ok: false, card };
    throw error;
  }
}

// After grading the final screen, capture the actual next submit without
// delivering another response to the app or showing it to the actor.
export async function nextBase(page) {
  if (!await field(page).isVisible()) {
    const open = page.getByRole("button", { name: "まちの動き", exact: true });
    if (!await open.isVisible()) return null;
    await open.click();
  }
  const submitted = page.waitForRequest(request => request.method() === "POST" &&
    (request.url().endsWith("/extraction") ||
      (request.url().endsWith("/conversation") && request.postDataJSON()?.phase === "submit")), { timeout: 8000 }).catch(() => null);
  await page.route("**/conversation", route => route.abort());
  await page.route("**/extraction", route => route.abort());
  await field(page).fill("14時のグラフを見せて");
  await field(page).press("Enter");
  return (await submitted)?.postDataJSON().base ?? null;
}
