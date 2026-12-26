import { execFileSync } from "node:child_process";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";
import { loadConversation } from "../conversation-fixture.mjs";

// Exercise the opt-in bundle alongside the default bundle's legacy /conversation tests.
// Only the HTML, assets and fixed router are served. loadConversation supplies synthetic data.
let webRoot, local;
test.beforeAll(async () => {
  const { startLocalServer } = await import("../../../dist/api/local-server.js");
  webRoot = await mkdtemp(join(tmpdir(), "kanburi-conditions-"));
  execFileSync(process.execPath, ["node_modules/vite/bin/vite.js", "build", "--outDir", webRoot], {
    cwd: fileURLToPath(new URL("../../../apps/web/", import.meta.url)),
    env: { ...process.env, VITE_API_ORIGIN: "", VITE_TEAM_PREVIEW: "", VITE_PUBLIC_SITE: "",
      VITE_STRANDS_ANALYSIS: "fixed", VITE_CONVERSATION_CONDITIONS: "true" },
    stdio: "pipe",
  });
  local = await startLocalServer({}, { port: 0, webRoot });
});
test.afterAll(async () => {
  if (local) await new Promise(resolve => local.server.close(resolve));
  if (webRoot) await rm(webRoot, { recursive: true, force: true });
});

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });
const clock = page => page.getByLabel("地図の時刻", { exact: true });
const date = page => page.getByLabel("表示日", { exact: true });
const pin = (page, id) => page.locator('[data-location="' + id + '"]');
const end = page => page.getByLabel("終了時台", { exact: true });

async function send(page, text) {
  const field = page.getByRole("textbox", { name: "メッセージ" });
  await field.fill(text);
  await field.press("Enter");
  const turn = page.locator(".msg-turn").last();
  await expect(turn.locator(".msg-user")).toHaveText(text);
  return turn.locator(".msg-answer");
}

function track(page) {
  const calls = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url() === local.origin + "/conversation")
      calls.push(request.postDataJSON());
  });
  return calls;
}

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-06-13T12:00:00+09:00"));
  await loadConversation(page, local.origin, { fullDay: true });
  await page.getByRole("button", { name: "まちの動き" }).click();
  await send(page, "6月6日のマルート前の30代を15時台で");
  await expect(date(page)).toHaveValue("2026-06-06");
  await expect(clock(page)).toHaveValue("15");
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 6$/);
});

for (const [text, field, op, expected, label] of [
  ["総曲輪は？", "place", "SET", { places: ["17"], age: 3, hour: 15 }, /15時台.*30代/],
  ["年齢関係なく", "age", "CLEAR", { places: ["09"], age: null, hour: 15 }, /15時台.*全年代/],
  ["時間指定だけ外して", "time", "CLEAR", { places: ["09"], age: 3, metric: "sum", from: 5, to: 23 }, /5〜23時台 合計.*30代/],
  ["13時と16時を比較", "time", "SET", { places: ["09"], age: 3, slots: [13, 16], baseline: "pair" }, /13時台.*16時台/],
  ["13時から16時までの合計", "time", "SET", { places: ["09"], age: 3, metric: "sum", from: 13, to: 15 }, /13〜15時台 合計.*30代/],
]) {
  test("isolated change from station, age 30s at 15:00 — " + text, { tag: op === "CLEAR" && field === "time" ? ["@smoke"] : [] }, async ({ page }) => {
    const calls = track(page);
    const answer = await send(page, text);
    await expect(answer).toContainText(label);
    const submitted = calls.find(t => t.phase === "submit");
    expect(submitted).toMatchObject({
      base: { places: ["09"], age: 3, hour: 15 },
      candidate: expected, conditions: expect.arrayContaining([expect.objectContaining({ field, op })]),
    });
    await send(page, "この時間のグラフ");
    await expect.poll(() => calls.find(t => t.phase === "submit" && t.text === "この時間のグラフ")?.base)
      .toMatchObject(expected);
  });
}

test("a whole-day total keeps the selected date, location and age across a follow-up", { tag: "@smoke" }, async ({ page }, info) => {
  const calls = track(page);
  const total = await send(page, "1日の合計は？");
  await expect(total.locator(".msg-condition")).toContainText(/2026-06-06.*5〜23時台 合計.*30代/);
  await expect(total).toContainText("118件");
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 118$/);
  await expect(date(page)).toHaveValue("2026-06-06");
  const day = calls.find(t => t.phase === "submit" && t.text === "1日の合計は？");
  expect(day.conditions).toEqual(expect.arrayContaining([
    expect.objectContaining({ field: "time", op: "SET", candidates: [expect.objectContaining({ value: "range:5-23" })] }),
    expect.objectContaining({ field: "metric", op: "SET" }),
  ]));
  expect(day.conditions.some(c => c.field === "date" && c.op === "SET")).toBe(false);
  await page.screenshot({ path: info.outputPath("day-total.png") });
  const next = await send(page, "総曲輪は？");
  await expect(next).toContainText("114件");
  await expect(pin(page, "17")).toHaveAccessibleName(/30代 114$/);
  const turn = calls.find(t => t.phase === "submit" && t.text === "総曲輪は？");
  expect(turn).toMatchObject({
    base: { places: ["09"], date: "2026-06-06", age: 3, metric: "sum", from: 5, to: 23 },
    conditions: expect.arrayContaining([expect.objectContaining({ field: "place", op: "SET" })]),
  });
});

test("missing end stays pending until the user gives the inclusive final hour", { tag: "@smoke" }, async ({ page }, info) => {
  const calls = track(page);
  await send(page, "12時から合計で");
  await expect(end(page)).toHaveValue("");
  await expect(end(page).locator('option[value="14"]')).toHaveCount(1);
  await expect(clock(page)).toHaveValue("15");
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 6$/);
  expect(calls.filter(t => t.phase === "submit")).toEqual([]);
  await page.screenshot({ path: info.outputPath("pending-end.png") });
  const answer = await send(page, "14時台まで");
  await expect(answer.locator(".msg-condition")).toContainText(/2026-06-06.*12〜14時台 合計.*30代/);
  await expect(answer).toContainText("25件");
  await expect(end(page)).toHaveCount(0);
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 25$/);
  await expect(clock(page)).toHaveValue("12");
  expect(calls.find(t => t.phase === "submit")).toMatchObject({
    base: { places: ["09"], age: 3, hour: 15, metric: "hour" },
    candidate: { places: ["09"], age: 3, from: 12, to: 14, metric: "sum" },
    conditions: expect.arrayContaining([
      expect.objectContaining({ field: "metric", candidates: [expect.objectContaining({ source: "pending", value: "sum" })] }),
    ]),
  });
  await page.screenshot({ path: info.outputPath("answered-end.png") });
});

test("manual changes and clear both discard the pending start", async ({ page }) => {
  await send(page, "12時から合計で");
  await expect(end(page)).toBeVisible();
  const calls = track(page);
  await clock(page).press("ArrowLeft");
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 8$/);
  await expect(end(page)).toHaveCount(0);
  expect(calls).toEqual([]);
  await send(page, "14時台まで");
  await expect(page.getByLabel("開始時台", { exact: true })).toBeVisible();
  await expect(clock(page)).toHaveValue("14");
  await send(page, "総曲輪は？");
  expect(calls.find(t => t.text === "総曲輪は？" && t.phase === "submit")?.base).toMatchObject({
    date: "2026-06-06", hour: 14, metric: "hour", age: 3, places: ["09"],
  });
  await expect(pin(page, "17")).toHaveAccessibleName(/30代 6$/);
  await send(page, "12時から合計で");
  await expect(end(page)).toBeVisible();
  await page.getByRole("button", { name: /クリア/ }).click();
  await expect(page.locator(".msg-turn")).toHaveCount(0);
  await expect(clock(page)).toHaveValue("11");
  await expect(date(page)).toHaveValue("2026-06-13");
  calls.length = 0;
  const result = await send(page, "総曲輪は？");
  expect(calls.find(t => t.phase === "submit")).toMatchObject({
    history: [], base: { date: "2026-06-13", hour: 11, age: null, metric: "hour" },
  });
  await expect(result.locator(".msg-condition")).toContainText(/11時台.*全年代/);
});

test("a new chart request replaces a pending range instead of supplying its end", async ({ page }) => {
  await send(page, "12時から合計で");
  await expect(end(page)).toBeVisible();
  const calls = track(page);
  const chart = await send(page, "14時のグラフ");
  await expect(end(page)).toHaveCount(0);
  await expect(chart.locator(".msg-condition")).toContainText(/2026-06-06.*14時台.*30代/);
  await expect(clock(page)).toHaveValue("14");
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 8$/);
  const turn = calls.find(t => t.phase === "submit");
  expect(turn.candidate).toMatchObject({ hour: 14, metric: "hour", places: ["09"], age: 3 });
  expect(turn.conditions.flatMap(c => c.candidates).some(c => c.source === "pending")).toBe(false);
});

test("one candidate outside the offered IDs blocks the whole map update", { tag: "@smoke" }, async ({ page }) => {
  const calls = track(page);
  const intercept = async route => {
    if (route.request().postDataJSON().phase !== "submit") return route.fallback();
    const reply = await (await route.fetch()).json();
    const conditions = reply.conditions.map(c => c.field === "place" ? { ...c, id: "unoffered" } : c);
    await route.fulfill({ json: { ...reply, conditions } });
  };
  await page.route(local.origin + "/conversation", intercept);
  const answer = await send(page, "総曲輪フェリオの14時のグラフ");
  await expect(answer.locator(".msg-meta")).toHaveText("確認");
  await expect(clock(page)).toHaveValue("15");
  await expect(pin(page, "09")).toHaveAttribute("data-lp", "A");
  await page.unroute(local.origin + "/conversation", intercept);
  await send(page, "この時間のグラフ");
  const submitted = calls.filter(t => t.phase === "submit");
  expect(submitted).toHaveLength(2);
  expect(submitted[1].base).toMatchObject({ places: ["09"], date: "2026-06-06", age: 3, hour: 15 });
});

test("only submit offers the grounded evening band, and the answer discloses it", async ({ page }) => {
  const question = "夕方の合計は？";
  const calls = track(page);
  const field = page.getByRole("textbox", { name: "メッセージ" });
  await field.fill(question);
  await expect(page.locator(".msg-preview")).toBeVisible();
  expect(calls.map(t => t.phase)).toEqual(["preview"]);
  expect(calls[0].conditions).toBeUndefined();
  await expect(clock(page)).toHaveValue("15");
  await field.press("Enter");
  const answer = page.locator(".msg-answer").last();
  await expect(answer.locator(".msg-assumption")).toContainText("16〜18時台");
  await expect(answer).toContainText("18件");
  expect(calls.map(t => t.phase)).toEqual(["preview", "submit"]);
  expect(calls[1]).toMatchObject({ hint: "time", options: ["evening", "unavailable"] });
});
