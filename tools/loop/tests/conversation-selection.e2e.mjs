import { expect, test } from "@playwright/test";
import { loadConversation } from "../conversation-fixture.mjs";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });
const clock = page => page.locator(".simple-time input");
const field = page => page.getByRole("textbox", { name: "メッセージ" });
const open = page => page.getByRole("button", { name: "まちの動き" }).click();
const pin = (page, id) => page.locator('[data-location="' + id + '"]');
const clear = page => page.getByRole("button", { name: /クリア/ }).click();
const answer = page => page.locator(".msg-turn").last().locator(".msg-answer");

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-06-13T12:00:00+09:00"));
  await loadConversation(page, origin, { fullDay: true });
  await open(page);
});

async function ask(page, text) {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(page.locator(".msg-turn").last().locator(".msg-user")).toHaveText(text);
}

// Both canonical local commands and /conversation may produce a reply. Inspect
// the next question's wire data separately to catch a stale map/panel split.
function nextTurn(page) {
  return page.waitForRequest(req => req.method() === "POST" && req.url() === origin + "/conversation" &&
    req.postDataJSON().phase === "submit", { timeout: 8000 }).then(req => req.postDataJSON());
}

test("S21/S22 – one location change preserves the chosen time and age until reset", { tag: "@smoke" }, async ({ page }, info) => {
  await ask(page, "マルート前の17時の30代は？");
  await expect(clock(page)).toHaveValue("17");
  await page.keyboard.press("Escape");
  await expect(field(page)).toBeHidden();
  await open(page);
  await ask(page, "総曲輪は？");
  await expect(pin(page, "17")).toHaveAttribute("data-lp", "A");
  await expect(clock(page)).toHaveValue("17");
  await expect(answer(page).locator(".msg-condition")).toContainText("17時台");
  await expect(answer(page).locator(".msg-condition")).toContainText("30代");
  await expect(pin(page, "17")).toHaveAccessibleName(/30代 6$/);

  const query = "6月13日の17時台、総曲輪フェリオの人流は？";
  await ask(page, query);
  await expect(answer(page)).toContainText("6件");
  await expect(answer(page).locator(".msg-condition")).toContainText("30代");
  await page.screenshot({ path: info.outputPath("selection-inherit.png") });

  await clear(page);
  await expect(clock(page)).toHaveValue("11");
  await expect(page.locator(".msg-turn")).toHaveCount(0);
  await ask(page, query);
  await expect(answer(page)).toContainText("120件");
  await expect(answer(page).locator(".msg-condition")).toContainText("全年代");
  await expect(pin(page, "17")).toHaveAccessibleName(/120$/);
  await page.screenshot({ path: info.outputPath("selection-reset.png") });
});

test("the same rule applies to date, interval, aggregation and individual overrides", async ({ page }, info) => {
  await ask(page, "6/6のマルート前の30代を12〜14時台の合計で");
  await ask(page, "やっぱり総曲輪で");
  await expect(answer(page)).toContainText("18件");
  await expect(answer(page).locator(".msg-condition")).toContainText("12〜14時台");
  await expect(pin(page, "17")).toHaveAccessibleName(/30代 18$/);
  await expect(page.getByLabel("表示日", { exact: true })).toHaveValue("2026-06-06");
  const request = nextTurn(page);
  await ask(page, "13時台だけ見せて");
  const turn = await request;
  expect(turn.version).toBe(2);
  expect(turn.base).toMatchObject({ date: "2026-06-06", places: ["17"], age: 3, metric: "sum", from: 12, to: 14 });
  expect(turn.candidate).toMatchObject({ date: "2026-06-06", places: ["17"], age: 3, metric: "hour", hour: 13 });
  await expect(clock(page)).toHaveValue("13");
  const continued = nextTurn(page);
  await ask(page, "全年代で");
  expect(await continued).toMatchObject({
    history: ["6/6のマルート前の30代を12〜14時台の合計で", "やっぱり総曲輪で", "13時台だけ見せて"],
    base: { date: "2026-06-06", places: ["17"], age: 3, metric: "hour", hour: 13 },
    candidate: { date: "2026-06-06", places: ["17"], age: null, metric: "hour", hour: 13 },
  });
  await expect(pin(page, "17")).toHaveAccessibleName(/100$/);
  await expect(clock(page)).toHaveValue("13");
  await page.screenshot({ path: info.outputPath("selection-override.png") });
  await clear(page);
  const after = nextTurn(page);
  await ask(page, "中央通りのグラフを見せて");
  expect(await after).toMatchObject({ history: [], base: {
    places: ["17", "20"], date: "2026-06-13", age: null, hour: 11, metric: "hour", from: 5, to: 23, forecast: false,
  } });
});

test("S03 – a manual change discards an unfinished change of place and date", async ({ page }) => {
  await ask(page, "マルート前の17時の30代は？");
  await field(page).fill("6/6の中央通り");
  await expect(page.locator(".msg-preview")).toBeVisible();
  await clock(page).press("ArrowLeft");
  await clock(page).press("ArrowLeft");
  await clock(page).press("ArrowLeft");
  await expect(clock(page)).toHaveValue("14");
  await expect(pin(page, "09")).toHaveAccessibleName(/30代 8$/);
  const request = nextTurn(page);
  await ask(page, "この時間のグラフを見せて");
  expect((await request).base).toMatchObject({ places: ["09"], date: "2026-06-13", age: 3, hour: 14 });
});

test("K01 – changing just the view with text uses the current series locally", { tag: "@smoke" }, async ({ page }) => {
  await ask(page, "マルート前の14時台の30代をグラフで見せて");
  const active = answer(page);
  const calls = [];
  page.on("request", request => {
    if (request.resourceType() === "fetch" && !new URL(request.url()).pathname.startsWith("/assets/"))
      calls.push(request.url());
  });
  for (const [text, format] of [["表にして", "表"], ["グラフにして", "グラフ"]]) {
    await field(page).fill(text);
    await field(page).press("Enter");
    await expect(active.getByRole("button", { name: format, exact: true })).toHaveAttribute("aria-pressed", "true");
    await expect(clock(page)).toHaveValue("14");
    await expect(pin(page, "09")).toHaveAccessibleName(/30代 8$/);
    await expect(field(page)).toHaveValue("");
  }
  expect(calls).toEqual([]);
});

test("removing just the time or age restriction does not reset the other filters", { tag: "@smoke" }, async ({ page }) => {
  await ask(page, "6月6日の総曲輪フェリオの30代を12〜14時台の合計で");
  await expect(pin(page, "17")).toHaveAccessibleName(/30代 18$/);
  await ask(page, "時間の絞り込みを解除して");
  await expect(answer(page).locator(".msg-condition")).toContainText("5〜23時台");
  await expect(pin(page, "17")).toHaveAccessibleName(/30代 114$/);
  await ask(page, "年代だけクリア");
  await expect(answer(page).locator(".msg-condition")).toContainText("全年代");
  await expect(answer(page).locator(".msg-condition")).toContainText("5〜23時台");
  await expect(page.getByLabel("表示日", { exact: true })).toHaveValue("2026-06-06");
  await expect(pin(page, "17")).toHaveAccessibleName(/1,?900$/);
});

test("入力サポートで予測のみの日を直接入力し、実測へ戻れる", async ({ page }) => {
  await page.getByRole("button", { name: "入力サポート", exact: true }).click();
  const date = page.getByLabel("表示日", { exact: true });
  const kind = page.getByLabel("データの種類");
  await date.fill("2026-06-14");
  await expect(kind).toHaveValue("forecast");
  await expect(pin(page, "17")).toHaveAccessibleName(/予測 234$/);
  await date.fill("2026-06-13");
  await expect(kind).toHaveValue("observed");
  await expect(pin(page, "17")).toHaveAccessibleName(/ 120$/);
});
