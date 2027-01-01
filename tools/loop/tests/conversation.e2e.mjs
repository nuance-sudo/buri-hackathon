import { loadConversation } from "../conversation-fixture.mjs";
import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");
test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });

test.beforeEach(async ({ page }, info) => {
  await page.clock.setFixedTime(new Date("2026-06-13T12:00:00+09:00"));
  await loadConversation(page, origin, { usual: info.tags.includes("@usual"), fullDay: info.tags.includes("@fullDay") });
});

async function openChat(page) {
  await page.getByRole("button", { name: "まちの動き" }).click();
  await expect(page.getByRole("textbox", { name: "メッセージ" })).toBeVisible();
}

function conversationResponse(page, phase, text) {
  return page.waitForResponse((response) => {
    const request = response.request();
    if (request.method() !== "POST" || response.url() !== origin + "/conversation") return false;
    const input = request.postDataJSON();
    return input.phase === phase && input.text === text;
  });
}

async function expectRoute(pending, tool) {
  const response = await pending;
  expect(response.ok()).toBeTruthy();
  const result = await response.json();
  expect(result.provider).toBe("fixed");
  expect(result.agent).toBe(tool ? "fixed" : undefined);
  expect(result.tool).toEqual(tool);
}

async function send(page, text, tool) {
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const pending = conversationResponse(page, "submit", text);
  await field.fill(text);
  await field.press("Enter");
  await expectRoute(pending, tool);
  const response = page.locator(".msg-turn").last();
  await expect(response.locator(".msg-user")).toHaveText(text);
  return response.locator(".msg-answer");
}

test("camera hours run from 05:00 through the 23:00 slot", { tag: "@fullDay" }, async ({ page }, info) => {
  const clock = page.locator(".simple-time input");
  await expect(clock).toHaveAttribute("min", "5");
  await expect(clock).toHaveAttribute("max", "23");
  await clock.press("End");
  await expect(clock).toHaveValue("23");
  await openChat(page);
  await expect(await send(page, "富山駅の4時台")).toContainText("5時〜24時");
  await expect(clock).toHaveValue("23");
  await expect(await send(page, "富山駅と総曲輪を5時から24時までの合計で比較")).toContainText("5〜23時台");
  await expect(clock).toHaveValue("5");
  await page.getByRole("button", { name: "条件", exact: true }).click();
  await expect(page.getByLabel("開始時刻").locator("option")).toHaveCount(19);
  await expect(page.getByLabel("終了時刻")).toHaveValue("23");
  await page.screenshot({ path: info.outputPath("camera-hours.png") });
});

test("a draft leaves the map fixed, then time comparison and analysis use the same observations", { tag: "@smoke" }, async ({ page }) => {
  await openChat(page);
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  const text = "富山駅と総曲輪の30代を12時から14時台までの合計で比較";
  const preview = conversationResponse(page, "preview", text);
  await field.fill(text);
  await expectRoute(preview);
  await expect(page.locator(".msg-preview")).toContainText("25 件");
  await expect(clock).toHaveValue("11");
  const submit = conversationResponse(page, "submit", text);
  await field.press("Enter");
  await expectRoute(submit);
  await expect(clock).toHaveValue("12");
  await expect(page.locator('[data-location="09"]')).toHaveAccessibleName(/30代 25$/);
  const evidence = page.locator(".msg-turn").last().locator("details");
  await evidence.getByText("根拠と集計条件").click();
  await expect(evidence).toContainText("延べ通過数");
  await expect(evidence).toContainText("12〜14時台");
  const best = "1時間だけ出店するならどこで何時？";
  const bestPreview = conversationResponse(page, "preview", best);
  await field.fill(best);
  await expectRoute(bestPreview);
  await expect(clock).toHaveValue("12");
  const recommendation = await send(page, best, { name: "timeSeries", operation: "best" });
  await expect(recommendation).toContainText("13時台が最多の12件");
  if (process.env.VITE_STRANDS_ANALYSIS === "fixed") {
    await expect(recommendation).toContainText("候補と同じ地点・時刻の前週は12件");
    await expect(recommendation).toContainText("過去4週の同じ曜日・時刻の平均は12件（有効1日）");
  }
  const table = await send(page, "12時と13時を比較して", { name: "timeSeries", operation: "hours" });
  await expect(table).toContainText("+7件");
  const rate = await send(page, "何％増えた？", { name: "timeSeries", operation: "hours" });
  await expect(rate).toContainText("140％増");
  await rate.getByRole("button", { name: "12時台を地図に表示" }).click();
  await expect(clock).toHaveValue("12");
  await expect(page.locator('[data-location="09"]')).toHaveAccessibleName(/30代 5$/);
  await expect(await send(page, "女性だけ")).toContainText("5 件");
});

test("using the map while a weekly analysis is pending does not commit an unloaded comparison", async ({ page }) => {
  await openChat(page);
  const text = "中央通りの13時は前週から何％増えた？";
  const preview = conversationResponse(page, "preview", text);
  await page.getByRole("textbox", { name: "メッセージ" }).fill(text);
  await expectRoute(preview);
  await expect(page.locator(".msg-preview")).toBeVisible();
  const clock = page.locator(".simple-time input");
  await expect(clock).toHaveValue("11");
  await clock.press("ArrowRight");
  await expect(clock).toHaveValue("12");
  await expect(page.locator(".msg-preview")).toHaveCount(0);
  await expect(page.locator(".msg-turn").last()).not.toContainText(text);
  await expect(page.locator(".msg-answer").last()).not.toContainText("必要な値がそろいません");
  await expect(await send(page, text, { name: "comparePlaces", operation: "rate" })).toContainText("20％増");
});

test("clarifications preserve the last committed time and the next turn can finish the task", async ({ page }, testInfo) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page);
  await expect(await send(page, "中央通りの13時を前週と比較")).toContainText("20件多かった");
  await page.screenshot({ path: testInfo.outputPath("conversation-mobile.png") });
  await expect(await send(page, "何％増えた？", { name: "comparePlaces", operation: "rate" })).toContainText("20％増");
  await expect(await send(page, "試食を5%分用意", { name: "comparePlaces", operation: "share" })).toContainText("目安は6個");
  const chart = await send(page, "14時のグラフを見せて");
  await expect(chart.locator('.msg-widget[data-kind="chart"]')).toBeVisible();
  await expect(page.locator(".simple-time input")).toHaveValue("14");
  await send(page, "富山駅周辺の13時のランキング");
  await expect(await send(page, "その中で一番少ないところは？")).toContainText("上位5地点と");
  await expect(page.locator(".simple-time input")).toHaveValue("13");
  await expect(await send(page, "上位5地点", { name: "comparePlaces", operation: "minimum" })).toContainText("最少の120件");
  await expect(await send(page, "実際の乗降人数は？")).toContainText("分かりません");
});

test("ordinal references use the previous ranking without an undo button", async ({ page }) => {
  await openChat(page);
  const rank = await send(page, "富山駅周辺の13時のランキング");
  await expect(rank).toContainText("親水広場が150件で最多");
  await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toHaveCount(0);
  await expect(await send(page, "2位を見せて")).toContainText("アーバンプレイスの延べ通過数は130件");
  await expect(page.locator('[data-location="02"]')).toHaveAttribute("data-lp", "A");
  await expect(await send(page, "1位に戻って")).toContainText("親水広場の延べ通過数は150件");
  await expect(page.locator('[data-location="01"]')).toHaveAttribute("data-lp", "A");
  await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toHaveCount(0);
  await expect(page.locator(".simple-time input")).toHaveValue("13");
});

async function delayAnswer(page, text) {
  let release, started, finished;
  const gate = new Promise((resolve) => { release = resolve; });
  const waiting = new Promise((resolve) => { started = resolve; });
  const completed = new Promise((resolve) => { finished = resolve; });
  await page.route(origin + "/conversation", async (route) => {
    const input = route.request().postDataJSON();
    if (input.phase !== "submit" || input.text !== text) return route.fallback();
    started();
    await gate;
    try {
      await route.fulfill({ json: { provider: "fixed", choice: "chart" } });
    } catch (error) {
      // Chromium can cancel the intercepted request when the next input aborts fetch.
      if (!(error instanceof Error) || !/aborted|canceled|cancelled|Invalid InterceptionId/i.test(error.message)) throw error;
    } finally {
      finished();
    }
  });
  return { release, waiting, completed };
}

test("a newer submitted question supersedes a delayed answer", { tag: "@smoke" }, async ({ page }) => {
  await openChat(page);
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  const { release, waiting, completed } = await delayAnswer(page, "12時のグラフを見せて");
  try {
    await field.fill("12時のグラフを見せて");
    await field.press("Enter");
    await waiting;
    await expect(clock).toHaveValue("11");
    await expect(await send(page, "14時のグラフを見せて")).toContainText("14時台");
    await expect(clock).toHaveValue("14");
  } finally {
    release();
  }
  await completed;
  await expect(page.locator(".msg-user")).toHaveCount(1);
  await expect(page.locator(".msg-user").last()).toHaveText("14時のグラフを見せて");
  await expect(clock).toHaveValue("14");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("Kanburi branding loads on desktop and mobile", async ({ page }) => {
  await expect(page).toHaveTitle(/勘ぶり。/);
  const logo = page.getByRole("img", { name: "勘ぶり。" });
  await logo.evaluate(image => image.decode());
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    await expect(logo).toBeInViewport({ ratio: 1 });
    await expect(page.getByLabel("表示日", { exact: true })).toBeInViewport();
  }
  await page.evaluate(async () => {
    const manifest = document.querySelector('link[rel="manifest"]').href;
    const { icons } = await (await fetch(manifest)).json();
    const sources = [
      document.querySelector('link[rel="icon"]').href,
      document.querySelector('link[rel="apple-touch-icon"]').href,
      ...icons.map(icon => new URL(icon.src, manifest).href),
    ];
    await Promise.all(sources.map(src => {
      const image = new Image();
      image.src = src;
      return image.decode();
    }));
  });
});

test("initially the map is wide and the input and normal-map controls are absent", async ({ page }, testInfo) => {
  await expect(page.getByRole("textbox", { name: "メッセージ" })).toBeHidden();
  await expect(page.getByRole("link", { name: /通常/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: /通常/ })).toHaveCount(0);
  await expect(page.getByRole("button", { name: "まちの動き" })).toBeVisible();
  await expect(page.locator(".map-frame")).toHaveAttribute("data-map-ready", "true");
  await page.screenshot({ path: testInfo.outputPath("minimized-desktop.png") });
  const date = page.getByLabel("表示日", { exact: true });
  await date.fill("2026-06-12");
  await expect(page.getByRole("alert")).toContainText("この日のデータはありません");
  await expect(date).toHaveValue("2026-06-13");
});

test("clearing a conversation keeps the panel open and restores the initial map and next request", { tag: "@smoke" }, async ({ page }, testInfo) => {
  await openChat(page);
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  const marker = page.locator('[data-location="09"]');
  await send(page, "富山駅と総曲輪の30代を12時から14時台までの合計で比較");
  await expect(clock).toHaveValue("12");
  await expect(marker).toHaveAccessibleName(/30代 25$/);
  await field.fill("富山駅周辺のランキング");
  await expect(page.locator(".msg-preview")).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("conversation-before-clear.png") });
  await page.getByRole("button", { name: /クリア/ }).click();
  await expect(field).toBeVisible();
  await expect(field).toHaveValue("");
  await expect(page.locator(".msg-welcome")).toBeVisible();
  await expect(page.locator(".msg-preview")).toHaveCount(0);
  await expect(page.locator(".msg-turn")).toHaveCount(0);
  await expect(page.getByRole("button", { name: "元に戻す", exact: true })).toHaveCount(0);
  await expect(clock).toHaveValue("11");
  await expect(page.locator(".simple-kind")).toHaveText("今日 · 全体 · 件/時");
  await expect(marker).toHaveAccessibleName(/120$/);
  await expect(page.locator('[data-location="17"]')).toHaveAttribute("data-lp", "A");
  await expect(page.locator('[data-location="20"]')).toHaveAttribute("data-lp", "B");
  await page.screenshot({ path: testInfo.outputPath("conversation-after-clear.png") });
  const request = page.waitForRequest((req) => req.method() === "POST" && req.url() === origin + "/conversation" && req.postDataJSON().phase === "submit");
  await send(page, "14時のグラフを見せて");
  const input = (await request).postDataJSON();
  expect(input.history).toEqual([]);
  expect(input.base).toEqual({
    view: "home", places: ["17", "20"], date: "2026-06-13", forecast: false, hour: 11,
    age: null, from: 5, to: 23, metric: "hour", area: null, all: false, zoom: 0,
  });
});

test("clearing on a phone restores the latest observation from a forecast", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await openChat(page);
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const date = page.getByLabel("表示日", { exact: true });
  const source = page.getByLabel("データの種類");
  const marker = page.locator('[data-location="20"]');
  await field.fill("6月14日の予測");
  await field.press("Enter");
  await expect(date).toHaveValue("2026-06-14");
  await expect(source).toHaveValue("forecast");
  await expect(marker).toHaveAccessibleName(/予測 234$/);
  await page.getByRole("button", { name: /クリア/ }).click();
  await expect(field).toBeVisible();
  await expect(page.locator(".msg-turn")).toHaveCount(0);
  await expect(date).toHaveValue("2026-06-13");
  await expect(source).toHaveValue("observed");
  await expect(marker).toHaveAccessibleName(/120$/);
});

test("clearing during a delayed answer ignores the stale response", { tag: "@smoke" }, async ({ page }) => {
  await openChat(page);
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  const { release, waiting, completed } = await delayAnswer(page, "12時のグラフを見せて");
  try {
    await field.fill("12時のグラフを見せて");
    await field.press("Enter");
    await waiting;
    await page.getByRole("button", { name: /クリア/ }).click();
  } finally {
    release();
  }
  await completed;
  await expect(page.locator(".msg-turn")).toHaveCount(0);
  await expect(field).toHaveValue("");
  await expect(clock).toHaveValue("11");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("conversation service failures preserve committed conditions and manual controls work", { tag: "@smoke" }, async ({ page }) => {
  await openChat(page);
  await send(page, "13時のグラフを見せて");
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  const failures = [
    { json: { provider: "fixed", choice: "unregistered" } },
    { json: { provider: "fixed", choice: "chart", agent: "fixed",
      tool: { name: "comparePlaces", operation: "rate" } } },
    { status: 503, json: { error: "unavailable" } },
  ];
  for (const failure of failures) {
    await page.route(origin + "/conversation", async (route) => {
      if (route.request().postDataJSON().phase !== "submit") return route.fallback();
      await route.fulfill(failure);
    });
    const pending = conversationResponse(page, "submit", "14時のグラフを見せて");
    await field.fill("14時のグラフを見せて");
    await field.press("Enter");
    await pending;
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(clock).toHaveValue("13");
    await expect(field).toHaveValue("14時のグラフを見せて");
    await expect(page.locator(".msg-turn")).toHaveCount(1);
    await expect(page.getByRole("button", { name: "条件を開く" })).toBeVisible();
    await expect(page.getByRole("link", { name: /通常/ })).toHaveCount(0);
    await expect(page.getByRole("button", { name: /通常/ })).toHaveCount(0);
    await page.unroute(origin + "/conversation");
  }
  await page.getByRole("button", { name: "条件", exact: true }).click();
  await page.getByRole("combobox", { name: "観測地点A" }).selectOption("02");
  await expect(page.locator('[data-location="02"]')).toHaveAttribute("data-lp", "A");
  await expect(clock).toHaveValue("13");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test("a single end time completes a pending interval without changing the places or attribute", async ({ page }) => {
  await openChat(page);
  const clock = page.locator(".simple-time input");
  await expect(await send(page, "富山駅と総曲輪の30代を12時から合計で比較")).toContainText("何時台まで");
  await expect(clock).toHaveValue("11");
  const answer = await send(page, "14時台まで");
  await expect(answer).toContainText("12〜14時台");
  await expect(page.locator('[data-location="09"]')).toHaveAccessibleName(/30代 25$/);
  await expect(clock).toHaveValue("12");
});

test("a vague time or ambiguous referent asks only for the missing condition", async ({ page }) => {
  await openChat(page);
  const clock = page.locator(".simple-time input");
  await expect(await send(page, "中央通りの30代を昼過ぎに")).toContainText("何時台");
  await expect(clock).toHaveValue("11");
  await expect(await send(page, "午後一時")).toContainText("中央通りの延べ通過数は6件");
  await expect(clock).toHaveValue("13");
  await expect(await send(page, "富山駅と総曲輪の30代と50代を14時で比較")).toContainText("どの年代");
  await expect(clock).toHaveValue("13");
  await send(page, "富山駅と総曲輪の30代を12〜14時台の合計で比較");
  await expect(await send(page, "そっち")).toContainText("どちらを見ますか");
  await expect(clock).toHaveValue("12");
  await send(page, "1時間だけ出店するならどこで何時？", { name: "timeSeries", operation: "best" });
  await expect(await send(page, "そっち")).toContainText("マルート前の延べ通過数は12件");
});

test("observed zeros count, while a missing hour invalidates the whole interval", { tag: "@smoke" }, async ({ page }) => {
  await openChat(page);
  await expect(await send(page, "中央通りの40代を12〜14時台の合計で")).toContainText("延べ通過数は0件");
  await expect(await send(page, "12〜15時台の合計で")).toContainText("未計測の値はゼロに含めていません");
});

test("an older observation and an issued forecast stay distinct on the map and in follow-ups", { tag: "@smoke" }, async ({ page }) => {
  await openChat(page);
  const date = page.getByLabel("表示日", { exact: true });
  async function selectDate(text) {
    const field = page.getByRole("textbox", { name: "メッセージ" });
    await field.fill(text);
    await field.press("Enter");
    await expect(page.locator(".msg-user").last()).toHaveText(text);
    await expect(page.locator(".msg-provider")).toHaveText("日付指定");
    return page.locator(".msg-answer").last();
  }
  const source = page.getByLabel("データの種類");
  await expect(date).toHaveValue("2026-06-13");
  await expect(await send(page, "中央通り 2025-04-01 13時")).toContainText("77件");
  await expect(date).toHaveValue("2025-04-01");
  await expect(await selectDate("最新の実測に戻って")).toContainText("120件");
  await expect(await selectDate("6月13日の予測")).toContainText("234件");
  await expect(source).toHaveValue("forecast");
  await expect(page.locator('[data-location="20"]')).toHaveAccessibleName(/予測 234$/);
  await expect(await send(page, "14時も見せて")).toContainText("予測");
  await expect(await send(page, "6月14日の実測")).toContainText("実測データがありません");
  await expect(date).toHaveValue("2026-06-13");
  await expect(source).toHaveValue("forecast");
  const requests = [];
  page.on("request", req => requests.push(new URL(req.url())));
  await expect(await selectDate("6月14日の予測")).toContainText("234件");
  await expect(date).toHaveValue("2026-06-14");
  expect(requests.some(url => url.pathname === "/transit-stop-hourly" && url.searchParams.get("date") === "2026-06-14")).toBe(false);
  expect(requests.some(url => url.pathname === "/conversation")).toBe(false);
  await expect(await selectDate("最新の実測を見せて")).toContainText("120件");
  await expect(date).toHaveValue("2026-06-13");
  await source.selectOption("forecast");
  await expect(source).toHaveValue("forecast");
  await source.selectOption("observed");
  await expect(source).toHaveValue("observed");
  await date.fill("2025-04-01");
  await expect(page.locator('[data-location="20"]')).toHaveAccessibleName(/77$/);
});

test.describe("same-weekday baseline", { tag: "@usual" }, () => {
  test("usual Saturdays preserve the selected site, age and unit across turns", async ({ page }, info) => {
    await openChat(page);
    const reads = [];
    page.on("request", request => {
      const url = new URL(request.url());
      if (url.pathname === "/pedestrian-counts") reads.push(url.searchParams.get("dateFrom"));
    });
    const period = "2026年6月13日の総曲輪フェリオ北西側の50代の11〜15時台";
    await expect(await send(page, period + "の合計で見せて")).toContainText("80件");
    expect(reads).toEqual([]);
    const answer = await send(page, "普段の土曜日の平均");
    await expect(answer).toContainText("直前4回の土曜");
    await expect(answer).toContainText("推定50代");
    await expect(answer).toContainText("11〜15時台");
    await expect(answer).toContainText("有効4/4日");
    await expect(answer.locator("table")).toContainText("55.25件");
    await expect(answer.locator("table")).toContainText("+44.8%");
    await expect(answer).not.toContainText("中央通り");
    expect(reads.sort()).toEqual(["2026-05-16", "2026-05-23", "2026-05-30", "2026-06-06"]);
    await page.screenshot({ path: info.outputPath("usual-saturdays.png") });
    await expect(await send(page, period + "の1時間あたりの平均を見せて")).toContainText("16件/時");
    await expect((await send(page, period + "について、普段の土曜日の平均を教えて")).locator("table")).toContainText("11.1件/時");
    await expect((await send(page, "直近4回の土曜の合計の平均")).locator("table")).toContainText("55.25件");
    expect(reads).toHaveLength(4);
  });

  test("usual comparison uses the end boundary and keeps previous week separate", async ({ page }) => {
    await openChat(page);
    const result = await send(page, "総曲輪フェリオ北西側の2026年6月13日（土）11時から16時までの50代の人流を普段の土曜と比較したい");
    await expect(result).toContainText("11〜15時台");
    await expect(result.locator("table")).toContainText("55.25件");
    await expect(result).not.toContainText("中央通り");
    await expect(page.locator('[data-location="17"]')).toHaveAccessibleName(/50代 80$/);
    await expect(await send(page, "前週と比べて何％増えた？", { name: "comparePlaces", operation: "rate" })).toContainText("12.7％増");
  });

  test("a usual-day average asks only for the unit and preserves the pending interval", async ({ page }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await openChat(page);
    const prompt = await send(page, "総曲輪の50代で12〜15時台の普段の土曜日の平均は？");
    await expect(prompt).toContainText("合計と1時間あたりのどちら");
    await expect(page.locator(".simple-time input")).toHaveValue("11");
    const answer = await send(page, "合計で");
    await expect(answer).toContainText("12〜15時台");
    await expect(answer.locator("table")).toContainText("46.25件");
    await expect(page.locator(".simple-time input")).toHaveValue("12");
    await answer.getByRole("button", { name: "1時間あたり" }).click();
    await expect(page.locator(".msg-answer").last().locator("table")).toContainText("11.6件/時");
    await expect(page.locator('[data-location="17"]')).toHaveAccessibleName(/50代 16$/);
  });

  test("usual comparison refuses a different version and the map stays usable", async ({ page }) => {
    await openChat(page);
    await send(page, "総曲輪の13時");
    await page.route("**/pedestrian-counts?**", route => {
      const date = new URL(route.request().url()).searchParams.get("dateFrom");
      if (date !== "2026-05-30") return route.fallback();
      return route.fulfill({ json: { items: [] }, headers: { "x-snapshot-version": "other" } });
    });
    await page.getByRole("button", { name: "条件", exact: true }).click();
    await page.getByRole("button", { name: "普段と比較", exact: true }).click();
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(page.locator(".simple-time input")).toHaveValue("13");
    await page.unroute("**/pedestrian-counts?**");
    await page.getByRole("button", { name: "普段と比較", exact: true }).click();
    await expect(page.locator(".msg-answer").last()).toContainText("有効4/4日");
  });

  test("usual comparison survives a missing end time and a single-hour follow-up", async ({ page }) => {
    await openChat(page);
    await expect(await send(page, "総曲輪の50代を11時から普段の土曜日と比較")).toContainText("何時台まで");
    const result = await send(page, "15時台まで");
    await expect(result.locator("table")).toContainText("55.25件");
    await expect((await send(page, "13時台は？")).locator("table")).toContainText("11.5件");
  });
});

test("the city profile follows the selected location and radius without losing the chat", { tag: "@smoke" }, async ({ page }, info) => {
  await openChat(page);
  await send(page, "中央通りの13時を前週と比較");
  await page.getByRole("button", { name: "都市プロファイル" }).click();
  await expect(page.getByRole("textbox", { name: "メッセージ" })).toBeHidden();
  const profile = page.getByRole("complementary", { name: "都市プロファイル" });
  await expect(profile.getByRole("combobox", { name: "観測地点" })).toHaveValue("20");
  await expect(page.locator(".map-frame")).toHaveAttribute("data-ring", "off");
  await profile.getByRole("button", { name: "周辺環境" }).click();
  await expect(profile).toContainText("120 件");
  await expect(profile).toContainText("250 件");
  await profile.getByRole("button", { name: "500m" }).click();
  await expect(profile).toContainText("500 件");
  await expect(page.locator(".map-frame")).toHaveAttribute("data-ring", "on");
  await page.screenshot({ path: info.outputPath("city-profile.png") });
  await page.keyboard.press("Escape");
  await expect(profile).toBeHidden();
  await expect(page.locator(".map-frame")).toHaveAttribute("data-ring", "off");
  await openChat(page);
  await expect(page.locator(".msg-turn")).toContainText("20件多かった");
});

async function openPassers(page) {
  await page.getByRole("button", { name: "都市プロファイル" }).click();
  const profile = page.getByRole("complementary", { name: "都市プロファイル" });
  await expect(profile.getByRole("button", { name: "通行者" })).toHaveAttribute("aria-pressed", "true");
  return profile;
}

test("the city profile opens on passers-by with composition, baseline and hour window", async ({ page }, info) => {
  const query = page.waitForRequest(req => {
    const url = new URL(req.url());
    return url.pathname === "/pedestrian-counts" && url.searchParams.has("locationId");
  });
  const profile = await openPassers(page);
  const params = new URL((await query).url()).searchParams;
  expect(Object.fromEntries(params)).toEqual({ locationId: "17", dateFrom: "2026-05-16", dateTo: "2026-06-13" });
  const report = profile.getByRole("region", { name: "普段との比較" });
  await expect(report).toContainText("120件");
  await expect(report).toContainText("普段（1/4日）100件");
  await expect(report).toContainText("年代の分類率 5%");
  await expect(report.getByRole("row", { name: /30代/ })).toContainText("100%");
  await page.screenshot({ path: info.outputPath("city-profile-passers-desktop.png") });
  await profile.getByRole("button", { name: "性別" }).click();
  await expect(report.getByRole("row", { name: /女性/ })).toContainText("33.3%");
  await profile.getByLabel("終了 JST").selectOption("13");
  await expect(report).toContainText("240件");
  await profile.getByLabel("開始 JST").selectOption("12");
  await expect(page.locator(".simple-time input")).toHaveValue("12");
  await profile.getByLabel("観測地点").selectOption("09");
  await profile.getByRole("button", { name: "年代" }).click();
  await expect(report).toContainText("分類済み 17件");
  await expect(page.locator('[data-location="09"]')).toHaveAttribute("data-focus", "primary");
});

test("the profile keeps forecasts separate from observed attributes", async ({ page }) => {
  const profile = await openPassers(page);
  await expect(profile.getByRole("table")).toBeVisible();
  const source = page.getByLabel("データの種類");
  await source.selectOption("forecast");
  await expect(profile).toContainText("234");
  await expect(profile.getByRole("table")).toHaveCount(0);
  await source.selectOption("observed");
  await expect(profile.getByRole("table")).toBeVisible();
});

test("the profile rejects a different snapshot without losing the selected map reading", async ({ page }) => {
  await page.route(origin + "/pedestrian-counts?*", route => {
    if (!new URL(route.request().url()).searchParams.has("locationId")) return route.fallback();
    return route.fulfill({ json: { items: [], provenance: [] }, headers: { "x-snapshot-version": "new" } });
  });
  const profile = await openPassers(page);
  await expect(profile).toContainText("配信版の切り替え中");
  await expect(profile.getByRole("table")).toHaveCount(0);
  await expect(page.locator('[data-location="17"]')).toHaveAccessibleName(/120$/);
});

test("phone profile distinguishes unsupported attributes from missing counts", async ({ page }, info) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const profile = await openPassers(page);
  await profile.getByRole("button", { name: "性別" }).click();
  const male = profile.getByRole("row", { name: /男性/ });
  await expect(male).toContainText("66.7%");
  await expect(male).toBeInViewport();
  await page.screenshot({ path: info.outputPath("city-profile-passers-mobile.png") });
  await profile.getByLabel("観測地点").selectOption("06");
  await expect(profile).toContainText("属性非対応");
  await expect(profile).toContainText("120件");
  await profile.getByLabel("開始 JST").selectOption("15");
  await expect(profile).toContainText("欠測");
  await expect(profile.getByRole("table")).toHaveCount(0);
});

test("area comparison totals camera passages and keeps the scope for follow-ups", { tag: "@smoke" }, async ({ page }, info) => {
  await openChat(page);
  const text = "駅前エリアと総曲輪エリアの13時の合計を比較";
  const field = page.getByRole("textbox", { name: "メッセージ" });
  await field.fill(text);
  await expect(page.locator(".msg-preview")).toContainText("1,600件");
  await expect(page.getByRole("slider", { name: "地図の時刻", exact: true })).toHaveValue("11");
  const answer = await send(page, text);
  await expect(answer.locator("tbody tr")).toHaveText(["富山駅周辺131,600件", "総曲輪・西町141,680件"]);
  await expect(answer).toContainText("80件多い");
  await expect(page.locator('[data-location][data-focus="primary"], [data-location][data-focus="comparison"]')).toHaveCount(0);
  await page.screenshot({ path: info.outputPath("conversation-areas.png") });
  const range = await send(page, "12〜14時の30代は？");
  await expect(range.locator("tbody tr")).toHaveText(["富山駅周辺11205件", "総曲輪・西町14252件"]);
  const zero = await send(page, "20代は？");
  await expect(zero.locator("tbody tr")).toHaveText(["富山駅周辺110件", "総曲輪・西町140件"]);
  const empty = await send(page, "9時は？");
  await expect(empty).not.toContainText("欠測");
  await expect(empty.locator("tbody tr")).toHaveText(["富山駅周辺0—", "総曲輪・西町0—"]);
  const point = await send(page, "富山駅と総曲輪の13時を比較");
  await expect(point.locator(".msg-widget")).toBeVisible();
});

async function sendComparison(page, text) {
  const field = page.getByRole("textbox", { name: "メッセージ" });
  await field.fill(text);
  await field.press("Enter");
  const turn = page.locator(".msg-turn").last();
  await expect(turn.locator(".msg-user")).toHaveText(text);
  return turn.locator(".msg-answer");
}

test("compare two Saturdays at the station without introducing another location", { tag: "@fullDay" }, async ({ page }, info) => {
  await openChat(page);
  await send(page, "中央通りの30代");
  const first = await sendComparison(page, "土曜日の富山駅の17時の全年代の人通り");
  await expect(first).toContainText("17時台 ・ 全年代");
  await expect(first.locator("tbody")).toHaveText("富山駅周辺131,560件");
  await expect((await sendComparison(page, "先週の土曜日は？")).locator("tbody")).toHaveText("富山駅周辺131,300件");
  const comparison = await sendComparison(page, "比較");
  await expect(comparison).toContainText("2026-06-06・2026-06-13 ・ 17時台");
  await expect(comparison.locator("tbody")).toHaveText("富山駅周辺1,300件1,560件+260件");
  await page.screenshot({ path: info.outputPath("station-dates.png") });
});

test("date-only traffic uses the observation window across weeks and forecast sources", { tag: "@fullDay" }, async ({ page }, info) => {
  await openChat(page);
  const answer = await sendComparison(page, "2026/6/6の富山駅の人通り");
  await expect(answer).toContainText("5〜23時台 合計");
  await expect(answer.locator("tbody")).toHaveText("富山駅周辺1324,700件");
  const next = await sendComparison(page, "翌週と比較");
  await expect(next.locator("tbody")).toHaveText("富山駅周辺24,700件29,680件+4,980件");
  const paired = await sendComparison(page, "6/13の駅前の予測と実測の比較");
  await expect(paired.locator("tbody")).toHaveText("富山駅周辺57,798件29,680件-28,118件");
  await expect(paired.locator("details")).toContainText("Synthetic forecast");
  await page.screenshot({ path: info.outputPath("station-forecast.png") });
  await expect(await sendComparison(page, "6/6の駅前の予測と実測の比較")).toContainText("予測が未発行");
  await expect(await sendComparison(page, "6/14の駅前の予測と実測の比較")).toContainText("実測が未到着");
});

test("station south weekday averages skip the Saturday on the map", { tag: "@fullDay" }, async ({ page }, info) => {
  await openChat(page);
  for (const text of ["富山駅南側の平日の平均", "平日平均"]) {
    const answer = await sendComparison(page, text);
    await expect(answer.locator("tbody")).toHaveText("駅構内・南2,280件5/5日");
    await expect(answer).toContainText("2026-06-08");
    await expect(page.getByLabel("表示日", { exact: true })).toHaveValue("2026-06-12");
  }
  await page.screenshot({ path: info.outputPath("station-weekdays.png") });
});

test("only an analysis submission runs Strands and an invalid plan leaves the map usable", { tag: "@smoke" }, async ({ page }, info) => {
  test.skip(process.env.VITE_STRANDS_ANALYSIS !== "fixed", "Synthetic Harness build only");
  await openChat(page);
  await send(page, "中央通りの13時台");
  await send(page, "前週と比較");
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const question = "なぜ増えた？";
  const draft = conversationResponse(page, "preview", question);
  await field.fill(question);
  expect((await draft).request().postDataJSON().sample).toBeUndefined();
  const waiting = page.locator(".msg-fishing");
  const catches = page.locator(".msg-catch");
  await expect(waiting).toHaveCount(0);
  await expect(catches).toHaveCount(0);
  const release = Promise.withResolvers();
  await page.route("**/conversation", async route => {
    if (route.request().postDataJSON().phase === "submit") await release.promise;
    await route.continue();
  });
  const pending = conversationResponse(page, "submit", question);
  await field.press("Enter");
  try {
    await expect(waiting.locator("canvas")).toBeVisible();
    await expect.poll(() => waiting.locator("canvas").evaluate(canvas =>
      canvas.getContext("2d").getImageData(0, 0, canvas.width, canvas.height).data.some(value => value > 0)
    )).toBe(true);
    await expect(catches).toHaveCount(0);
    await page.locator(".messages").screenshot({ path: info.outputPath("fishing-wait.png") });
  } finally {
    release.resolve();
  }
  const plan = (await (await pending).json()).analysis;
  await page.unroute("**/conversation");
  expect(plan).toMatchObject({ version: "test", focus: "unknown" });
  expect(plan.reads).toEqual(expect.arrayContaining(["week", "usual"]));
  const answer = page.locator(".msg-turn").last().locator(".msg-answer");
  await expect(answer).toContainText("100件から6/13の120件");
  await expect(answer).toContainText("過去4週");
  await expect(answer).toContainText("要因は特定できません");
  await expect(waiting).toHaveCount(0);
  await expect(answer.locator(".msg-catch:last-child")).toHaveText(/釣果\s+\S+\s+\d+ cm/);
  const firstCatch = await catches.innerText();
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.locator(".messages").screenshot({ path: info.outputPath("fishing-answer.png") });
  await page.screenshot({ path: info.outputPath("strands-evidence.png") });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  await page.route("**/conversation", async route => {
    if (route.request().postDataJSON().phase === "preview") return route.continue();
    await route.fulfill({ json: { provider: "fixed", version: 2, purpose: "explain.result", need: "explain",
      choice: "analysis", agent: "fixed", tool: { name: "comparePlaces", operation: "compare" },
      analysis: { ...plan, version: "stale" } } });
  });
  await field.fill("なぜ先週より多かった？");
  await field.press("Enter");
  await expect(page.getByText(/回答を確認できませんでした/)).toBeVisible();
  await expect(waiting).toHaveCount(0);
  await expect(catches).toHaveCount(1);
  await expect(clock).toHaveValue("13");
  await page.unroute("**/conversation");
  await send(page, "14時のグラフ");
  await expect(clock).toHaveValue("14");
  await expect(catches).toHaveText([firstCatch]);
});

test("cancelling analysis on a narrow screen clears the boat without a catch", async ({ page }) => {
  await page.setViewportSize({ width: 360, height: 780 });
  await openChat(page);
  await send(page, "中央通りの13時台");
  await send(page, "前週と比較");
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const held = Promise.withResolvers();
  await page.route("**/conversation", async route => {
    if (route.request().postDataJSON().phase !== "submit") return route.continue();
    await held.promise;
    await route.abort();
  });
  try {
    await field.fill("なぜ増えた？");
    await field.press("Enter");
    await expect(page.locator(".msg-fishing")).toBeInViewport();
    await page.getByRole("button", { name: "取り消し", exact: true }).click();
    await expect(page.locator(".msg-fishing")).toHaveCount(0);
  } finally {
    held.resolve();
    await page.unrouteAll({ behavior: "wait" });
  }
  await expect(page.locator(".msg-catch")).toHaveCount(0);
});

test("agent quota errors keep the map and ordinary questions usable", async ({ page }, info) => {
  test.skip(process.env.VITE_STRANDS_ANALYSIS !== "fixed", "Synthetic Harness build only");
  await openChat(page);
  await send(page, "中央通りの13時台");
  await send(page, "前週と比較");
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  for (const [code, message] of [
    ["AGENT_DAILY_LIMIT", "本日の詳しい分析は3回まで"],
    ["AGENT_EVENT_LIMIT", "本日の詳しい分析は全体で100回"],
  ]) {
    await page.route("**/conversation", async route => {
      if (!route.request().postDataJSON().sample) return route.continue();
      await route.fulfill({ status: 429, json: { code } });
    });
    await field.fill("なぜ先週より多かった？");
    await field.press("Enter");
    await expect(page.getByText(message)).toBeVisible();
    await expect(clock).toHaveValue("13");
    await page.screenshot({ path: info.outputPath(code + ".png") });
    await page.unroute("**/conversation");
  }
  await send(page, "14時のグラフ");
  await expect(clock).toHaveValue("14");
});

test("keep both dates and the underground camera through comparison and explanation", { tag: "@fullDay" }, async ({ page }) => {
  await openChat(page);
  await sendComparison(page, "6/6の地下道の人通り");
  await sendComparison(page, "6/12は？");
  const reason = await sendComparison(page, "この差はどうして起きたんだろう？");
  await expect(reason).toContainText("原因を断定できません");
  await expect(reason.locator("tbody")).toHaveText("地下道南口1,900件2,280件+380件");
  const direct = await sendComparison(page, "6/6と6/12の地下道の人通りの差");
  await expect(direct.locator("tbody")).toHaveText("地下道南口1,900件2,280件+380件");
  const again = await sendComparison(page, "その理由は？");
  await expect(again).toContainText("2026-06-06（土曜）から2026-06-12（金曜）");
  await expect(again.locator("tbody tr")).toHaveCount(1);
  await expect(page.getByLabel("表示日", { exact: true })).toHaveValue("2026-06-12");
});

test("continue an implicit place comparison across date and age changes", { tag: ["@fullDay", "@smoke"] }, async ({ page }) => {
  await openChat(page);
  await sendComparison(page, "マルート前");
  await sendComparison(page, "富山駅北口");
  const pair = await sendComparison(page, "その比較");
  await expect(pair).toContainText("2026-06-13 実測 ・ 11時台 ・ 全年代 ・ マルート前、北口・中央");
  const shifted = await sendComparison(page, "前日は？");
  await expect(shifted).toContainText("2026-06-12 実測 ・ 11時台 ・ 全年代 ・ マルート前、北口・中央");
  await expect(page.getByLabel("表示日", { exact: true })).toHaveValue("2026-06-12");
  const filtered = await sendComparison(page, "30代は？");
  await expect(filtered).toContainText("推定30代 ・ マルート前、北口・中央");
  await expect(filtered).toContainText("北口・中央が3件多い");
});
