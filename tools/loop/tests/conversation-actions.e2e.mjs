import { expect, test } from "@playwright/test";
import { loadConversation } from "../conversation-fixture.mjs";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");
test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });

const field = page => page.getByRole("textbox", { name: "メッセージ" });
const latest = page => page.locator(".msg-answer").last();
const clock = page => page.getByLabel("地図の時刻", { exact: true });
const button = (parent, name) => parent.getByRole("button", { name, exact: true });

async function open(page, options = {}) {
  await page.clock.setFixedTime(new Date("2026-06-13T12:00:00+09:00"));
  await loadConversation(page, origin, { fullDay: true, ...options });
  await button(page, "まちの動き").click();
  await expect(field(page)).toBeVisible();
}

async function send(page, text) {
  await field(page).fill(text);
  await field(page).press("Enter");
  await expect(page.locator(".msg-turn .msg-user").last()).toHaveText(text);
  return latest(page);
}

// Observe actual model and data requests from the page, including previews.
function trackCalls(page) {
  const calls = [];
  page.on("request", request => {
    const url = new URL(request.url());
    if (url.origin === origin && request.resourceType() === "fetch" && !url.pathname.startsWith("/assets/"))
      calls.push(url.pathname === "/pedestrian-counts" ? url.searchParams.get("dateFrom") : url.pathname);
  });
  return calls;
}

async function weeklyExample(page) {
  await open(page, {
    adjustCount: row => row.locationId === "20" && row.hourJst === 13
      ? { ...row, passingCount: row.observedDateJst === "2026-06-13" ? 298 : 253 } : row,
  });
  await expect(await send(page, "中央通りの13時を前週と比較")).toContainText("45件");
}

test("U01 U20: a proportion recomputes from the same reading and validates the full input", { tag: "@smoke" }, async ({ page }, info) => {
  await weeklyExample(page);
  const answer = await send(page, "通過数の5%で試食を用意");
  const ratio = answer.getByLabel("割合（%）");
  await expect(ratio).toHaveValue("5");
  await expect(answer).toContainText("15個");
  await expect(answer).toContainText("298件");
  await expect(answer).toContainText("切り上げ");
  await expect(answer).toContainText("仮定");
  await expect(answer).toContainText("実人数");
  await expect(answer.locator(".msg-condition")).toContainText(/2026-06-13.*実測.*13時台/);
  const calls = trackCalls(page);
  await ratio.fill("10");
  await expect(answer).toContainText("30個");
  await expect(answer).not.toContainText("15個");
  await expect(ratio).toBeFocused();
  await page.screenshot({ path: info.outputPath("proportion.png") });
  await ratio.fill("5");
  await expect(answer).toContainText("15個");
  for (const input of ["", "-1", "101", "abc"]) {
    await ratio.fill(input);
    await expect(answer.getByRole("alert")).toBeVisible();
    await expect(answer).toContainText("15個");
  }
  await ratio.fill("0");
  await expect(answer.getByRole("alert")).toHaveCount(0);
  await expect(answer).toContainText("0個");
  await expect(page.locator('[data-location="20"]')).toHaveAccessibleName(/298$/);
  expect(calls).toEqual([]);
  const old = page.locator(".msg-turn").filter({ hasText: "試食を用意" });
  await send(page, "14時のグラフを見せて");
  await expect(old.getByLabel("割合（%）")).toHaveCount(0);
  await expect(old).toContainText("0個");
});

for (const [choice, result] of [
  ["当日の通過数に割合を掛ける", /14\.9件/],
  ["増減率", /17\.8[%％]/],
]) {
  test("U02–U04: cancel or clarify a percentage locally — " + choice, async ({ page }) => {
    await weeklyExample(page);
    const prompt = page.locator('[data-kind="clarification"]');
    await send(page, "5%なら？");
    await expect(prompt).toBeVisible();
    const calls = trackCalls(page);
    await button(prompt, "キャンセル").click();
    await expect(prompt).toHaveCount(0);
    await expect(clock(page)).toHaveValue("13");
    await expect(page.locator('[data-location="20"]')).toHaveAccessibleName(/298$/);
    expect(calls).toEqual([]);
    await send(page, "5%なら？");
    await expect(prompt).toBeVisible();
    calls.length = 0;
    await button(prompt, choice).press("Enter");
    await expect(latest(page)).toContainText(result);
    await expect(prompt).toHaveCount(0);
    expect(calls).toEqual([]);
  });
}

test("U05 U06 U15 U18: switching baselines and units reuses each day and preserves the map", { tag: "@smoke" }, async ({ page }, info) => {
  await open(page, { usual: true });
  const card = await send(page, "総曲輪フェリオの50代を11〜15時台の合計で前週と比較");
  await expect(card).toContainText("71件");
  const calls = trackCalls(page);
  // Keep the first read pending so the second click cannot hit an already warm cache.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route("**/pedestrian-counts?**", async route => {
    await gate;
    return route.fallback();
  }, { times: 1 });
  try {
    const started = page.waitForRequest("**/pedestrian-counts?**");
    await button(card, "普段（4週）").click();
    await started;
    await button(card, "普段（4週）").click();
    await expect(card).toContainText("71件");
  } finally {
    release();
  }
  await expect(card).toContainText("55.25件");
  await expect(card).toContainText("有効4/4日");
  await button(card, "前週").press("Enter");
  await expect(card).toContainText("71件");
  await button(card, "普段（4週）").press("Enter");
  await expect(card).toContainText("55.25件");
  await expect(page.locator('[data-location="17"]')).toHaveAccessibleName(/50代 80$/);
  await button(card, "1時間あたり").press("Enter");
  await expect(card).toContainText("11.1件/時");
  await expect(card).toContainText("+44.8%");
  await expect(page.locator('[data-location="17"]')).toHaveAccessibleName(/50代 16$/);
  await expect(page.getByLabel("表示日", { exact: true })).toHaveValue("2026-06-13");
  expect(calls.sort()).toEqual(["2026-05-16", "2026-05-23", "2026-05-30"]);
  await page.screenshot({ path: info.outputPath("comparison.png") });
});

for (const allMissing of [false, true]) {
  const scenario = allMissing ? "U08: no complete days" : "U07: one incomplete day";
  test(scenario + " in a four-week comparison", async ({ page }) => {
    await open(page, {
      usual: true,
      adjustCount(row) {
        const outage = allMissing ? row.observedDateJst !== "2026-06-13" : row.observedDateJst === "2026-05-16";
        return outage && row.hourJst === 11 ? { ...row, qualityFlag: "device_outage_notice" } : row;
      },
    });
    const card = await send(page, "総曲輪フェリオの50代を11〜15時台の合計で前週と比較");
    const calls = trackCalls(page);
    await button(card, "普段（4週）").click();
    await expect(card).toContainText(allMissing ? "有効0/4日" : "有効3/4日");
    if (allMissing) {
      await expect(card.locator("tbody td")).toHaveText([/有効0\/4日/, "欠測", "80件", "欠測", "算出不可（欠測）"]);
    } else {
      await expect(card).toContainText("60.33件");
      await expect(card).toContainText("+32.6%");
    }
    await expect(page.locator('[data-location="17"]')).toHaveAccessibleName(/50代 80$/);
    expect(calls.sort()).toEqual(["2026-05-16", "2026-05-23", "2026-05-30"]);
  });
}

test("U09–U11: zero is a valid operand but neither a rate denominator nor an outage", { tag: "@smoke" }, async ({ page }) => {
  await open(page, {
    adjustCount(row) {
      if (row.locationId !== "09") return row;
      if (row.hourJst === 17) return { ...row, qualityFlag: "device_outage_notice" };
      if (row.hourJst === 14 || row.observedDateJst === "2026-06-06")
        return { ...row, passingCount: 0, age30Count: 0, maleCount: 0, femaleCount: 0 };
      return row;
    },
  });
  const rate = await send(page, "マルート前の13時は前週から何％増えた？");
  await expect(rate).toContainText("算出不可");
  await expect(rate).not.toContainText(/Infinity|NaN|0[%％]/);
  const zero = await send(page, "14時台の通過数の10%で試食を用意");
  await zero.getByLabel("割合（%）").fill("5");
  await expect(zero.locator("output")).toContainText("0個");
  const missing = await send(page, "17時台の通過数の5%で試食を用意");
  await expect(missing).toContainText("欠測");
  await expect(missing).not.toContainText("0個");
  await expect(clock(page)).toHaveValue("14");
});

test("U13: a chart selection supplies the next calculation without inventing a unit", async ({ page }) => {
  await open(page);
  const graph = await send(page, "マルート前の13時のグラフを見せて");
  const calls = trackCalls(page);
  await button(graph, "17時台を表示").click();
  await expect(clock(page)).toHaveValue("17");
  expect(calls).toEqual([]);
  const answer = await send(page, "この時間に10%なら？");
  await button(answer, "当日の通過数に割合を掛ける").click();
  await expect(answer.locator("output")).toContainText("120件 × 10% ＝ 12件");
  await expect(answer).not.toContainText(/試食|12個/);
});

test("U19: invalid response fields cannot change the map or prevent manual recovery", { tag: "@smoke" }, async ({ page }) => {
  await open(page);
  await send(page, "マルート前の13時のグラフを見せて");
  const injected = [
    { choice: "unregistered" },
    { url: "https://example.invalid/" },
    { coordinates: [137.2, 36.7] },
    { passingCount: 999999 },
  ];
  for (const extra of injected) {
    const intercept = async route => {
      if (route.request().postDataJSON().phase !== "submit") return route.fallback();
      const response = await route.fetch();
      await route.fulfill({ json: { ...await response.json(), ...extra } });
    };
    await page.route(origin + "/conversation", intercept);
    await field(page).fill("総曲輪フェリオの14時のグラフを見せて");
    await field(page).press("Enter");
    await expect(page.getByRole("alert")).toBeVisible();
    await expect(clock(page)).toHaveValue("13");
    await expect(page.locator('[data-location="09"]')).toHaveAttribute("data-lp", "A");
    await expect(page.locator(".msg-turn")).toHaveCount(1);
    await page.unroute(origin + "/conversation", intercept);
    await field(page).fill("");
  }
  await clock(page).press("ArrowRight");
  await expect(clock(page)).toHaveValue("14");
  await expect(page.getByRole("alert")).toHaveCount(0);
});

test.describe("mobile controls", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 844 } });

  test("U14 U17: confirm an interval and switch units by touch and keyboard", { tag: "@smoke" }, async ({ page }, info) => {
    await open(page);
    await send(page, "マルート前の13時の30代は？");
    const ask = "12時から合計で";
    const prompt = page.locator('[data-kind="clarification"]');
    const end = prompt.getByLabel("終了時台");
    await send(page, ask);
    await end.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await expect(prompt).toHaveCount(0);
    await expect(field(page)).toBeFocused();
    await expect(clock(page)).toHaveValue("13");
    await send(page, ask);
    await expect(prompt).toBeVisible();
    const calls = trackCalls(page);
    await end.selectOption("14");
    await expect(clock(page)).toHaveValue("13");
    await page.screenshot({ path: info.outputPath("end-hour-mobile.png") });
    await button(prompt, "この時刻まで").tap();
    await expect(clock(page)).toHaveValue("12");
    await expect(latest(page)).toContainText("25件");
    await expect(page.locator('[data-location="09"]')).toHaveAccessibleName(/30代 25$/);
    const mean = button(latest(page), "1時間あたり");
    const sum = button(latest(page), "合計");
    await mean.tap();
    await expect(latest(page)).toContainText("8.3件/時");
    await expect(latest(page).locator('[aria-live="polite"]')).toContainText(/8\.3\s*件\/時/);
    await expect(mean).toHaveAttribute("aria-pressed", "true");
    await mean.press("ArrowLeft");
    await expect(sum).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(latest(page)).toContainText("25件");
    await expect(sum).toBeFocused();
    await page.keyboard.press("Tab");
    await expect(mean).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(latest(page)).toContainText("8.3件/時");
    await expect(mean).toBeFocused();
    expect(await latest(page).evaluate(el => el.scrollWidth <= el.clientWidth)).toBe(true);
    expect(calls).toEqual([]);
  });

  test("U12 U16: a two-series chart and its table select the same place and hour", { tag: "@smoke" }, async ({ page }, info) => {
    await open(page);
    const ask = "マルート前と総曲輪フェリオの13時の30代をグラフで見せて";
    const chart = latest(page).locator('[data-kind="chart"]');
    const calls = trackCalls(page);
    for (const keyboard of [false, true]) {
      await send(page, ask);
      await expect(chart).toBeVisible();
      calls.length = 0;
      if (keyboard) {
        await button(chart, "表").press("Enter");
        await button(chart, "総曲輪フェリオの14時台を選択").press("Enter");
      } else {
        await button(chart, "総曲輪フェリオ").tap();
        await page.screenshot({ path: info.outputPath("graph-mobile.png") });
        await button(chart, "14時台を表示").tap();
      }
      await expect(clock(page)).toHaveValue("14");
      await expect(page.locator('[data-location="17"]')).toHaveAttribute("data-lp", "A");
      await expect(page.locator('[data-location="09"]')).not.toHaveAttribute("data-lp", "B");
      await expect(latest(page)).toContainText("総曲輪フェリオ");
      await expect(latest(page)).toContainText("14時台");
      await expect(page.locator(".msg-turn").first().getByRole("button", { name: /時台を表示|時台を選択/ })).toHaveCount(0);
      expect(calls).toEqual([]);
      const request = page.waitForRequest(req => req.url() === origin + "/conversation" && req.postDataJSON().phase === "submit");
      await send(page, "この時間に10%なら？");
      expect((await request).postDataJSON().base).toMatchObject({ places: ["17"], hour: 14, age: 3, metric: "hour" });
      await button(latest(page), "当日の通過数に割合を掛ける").tap();
      await expect(latest(page)).toContainText("0.6件");
    }
  });
});

test("submitted questions can resolve a missing time or a review conflict without a second submit", async ({ page }, info) => {
  await open(page);
  await send(page, "マルート前の13時の30代は？");
  const submissions = [];
  await page.route(origin + "/conversation", async route => {
    const input = route.request().postDataJSON();
    if (input.phase !== "submit") return route.continue();
    submissions.push(input);
    const action = ["h14", "candidate", "unavailable"][submissions.length - 1];
    await route.fulfill({ json: { provider: "bedrock", version: 2, choice: "analysis", action } });
  });
  const result = await send(page, "12時から合計で");
  expect(submissions[0].hint).toBe("end");
  expect(submissions[0].options).toContain("h14");
  await expect(result.locator(".msg-assumption")).toContainText("14");
  await expect(result).toContainText("25件");
  await expect(page.locator('[data-kind="clarification"]')).toHaveCount(0);
  await expect(clock(page)).toHaveValue("12");
  await page.screenshot({ path: info.outputPath("automatic-hour.png") });
  await send(page, "マルート前の13時の30代は？");
  expect(submissions[1].hint).toBe("candidate");
  await expect(clock(page)).toHaveValue("13");
  await expect(latest(page).locator(".msg-assumption")).toBeVisible();
  await expect(await send(page, "夕方は？")).toContainText("この条件では集計できません");
  await expect(clock(page)).toHaveValue("13");
  expect(submissions).toHaveLength(3);
});
