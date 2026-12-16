import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) {
  throw new Error("Run Playwright via make verify (loopback analytics origin required).");
}

test.use({ serviceWorkers: "block" });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-05-04T01:00:00Z"));
});

async function intercept(page, rejectCounts = false) {
  const externalRequests = [];
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) {
      externalRequests.push(url.href);
      return route.abort();
    }
    if (rejectCounts && url.pathname === "/pedestrian-counts") {
      return route.fulfill({ status: 503, json: {
        error: { code: "SNAPSHOT_UNAVAILABLE", message: "The analytics snapshot is temporarily unavailable." },
      } });
    }
    return route.continue();
  });
  return externalRequests;
}

test("renders fixture measurements, provenance, and the selected camera through the live API", async ({ page }, testInfo) => {
  const externalRequests = await intercept(page);
  await page.goto(origin + "/?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce");
  await page.getByRole("button", { name: "都市プロファイル／詳細を開く" }).click();
  await page.getByRole("tab", { name: "明細表" }).click();
  const selector = page.getByRole("combobox", { name: "カメラ地点" });
  await expect(selector).toHaveValue("SYN_CAM_01");
  await expect(selector.locator("option:checked")).toHaveText("Synthetic CAM 01");
  await expect(page.getByText("12.34", { exact: true })).toBeVisible();
  await expect(page.getByText("EPSG:4326")).toBeVisible();
  await expect(page.getByText("Asia/Tokyo")).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "2026-05-02" })).toContainText("未計測");
  await expect(page.getByRole("row").filter({ hasText: "2026-05-02" })).toContainText("missing_source_file");
  await expect(page.getByText("0 人", { exact: true })).toBeVisible();
  await expect(page.getByText("all_zero_unannotated")).toBeVisible();
  await expect(page.getByText("15 人", { exact: true })).toBeVisible();
  await expect(page.getByText("synthetic_reference", { exact: true })).toBeVisible();
  await page.screenshot({ path: testInfo.outputPath("vertical-slice.png"), fullPage: true });
  await page.getByRole("tab", { name: "出典", exact: true }).click();
  const sources = page.getByRole("tabpanel", { name: "出典" });
  const passages = sources.getByRole("listitem").filter({ hasText: "Synthetic passages" });
  await expect(passages.getByText("Synthetic passages", { exact: true })).toBeVisible();
  await expect(passages.getByText("synthetic_fixture", { exact: true })).toBeVisible();
  await expect(sources.getByText(/^GTFS 版 SYN_SPECIAL/)).toBeVisible();
  await expect(sources.getByText("ローカル経緯度グリッド", { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: "明細表" }).click();

  const measurements = page.waitForResponse((response) => {
    const url = new URL(response.url());
    return url.pathname === "/pedestrian-counts" && url.searchParams.get("locationId") === "SYN_CAM_02" &&
      response.status() === 200;
  });
  await selector.selectOption("SYN_CAM_02");
  await expect(selector.locator("option:checked")).toHaveText("Synthetic CAM 02");
  await expect(page.getByText("12.342", { exact: true })).toBeVisible();
  const { items } = await (await measurements).json();
  expect(items.length).toBeGreaterThan(0);
  await expect(page.locator("tbody tr")).toHaveCount(items.length);
  for (const item of items) {
    const row = page.getByRole("row").filter({ hasText: item.observedDateJst });
    await expect(row.getByRole("cell").first()).toHaveText(item.passingCount === null ? "未計測" : `${item.passingCount} 人`);
    await expect(row).toContainText(item.qualityFlag);
  }
  await selector.selectOption("SYN_CAM_03");
  await expect(page.getByText("device_outage_notice").first()).toBeVisible();
  await expect(page.getByRole("row").filter({ hasText: "2026-05-05" })).toContainText("未計測");
  expect(externalRequests).toEqual([]);
});

test("shows the HTTP API error code and message", async ({ page }) => {
  const externalRequests = await intercept(page, true);
  await page.goto(origin + "/?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce");
  await expect(page.getByRole("alert")).toHaveText("SNAPSHOT_UNAVAILABLE · The analytics snapshot is temporarily unavailable.");
  expect(externalRequests).toEqual([]);
});

test("compares one observed window without treating missing weeks or unsupported attributes as zero", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const externalRequests = await intercept(page);
  await page.goto(origin + "/?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce");
  await page.getByRole("button", { name: "都市プロファイル／詳細を開く" }).click();
  const response = page.waitForResponse(r => {
    const url = new URL(r.url());
    return url.pathname === "/pedestrian-counts" && url.searchParams.get("locationId") === "SYN_CAM_01" &&
      url.searchParams.get("dateFrom") === "2026-04-06" && url.searchParams.get("dateTo") === "2026-05-04";
  });
  await page.getByRole("tab", { name: "通行者" }).click();
  const panel = page.getByRole("tabpanel", { name: "通行者" });
  const { items } = await (await response).json();
  expect(items.find(r => r.observedDateJst === "2026-05-04" && r.hourJst === 10)).toMatchObject({
    passingCount: 15, maleCount: 2, femaleCount: 2, age30Count: 2, age70PlusCount: 2,
  });
  // This fixture deliberately sums to 16 estimated ages for 15 passages.
  await expect(panel).toContainText("件数の不整合");
  await expect(panel).toContainText("15件");
  await panel.getByRole("button", { name: "性別" }).click();
  await expect(panel).toContainText("26.7%");
  await expect(panel).toContainText("未分類 11件");
  await expect(panel).toContainText("1/4日有効");
  await expect(panel).toContainText("+5件 · +50%");
  const male = panel.getByRole("row", { name: /男性/ });
  await expect(male).toContainText("+100%");
  await expect(male).toContainText("0pt");
  await expect(male).toContainText("少数");
  await expect(panel).toContainText("男性");
  await expect(panel).toContainText("女性");
  await panel.getByLabel("終了 JST").selectOption("12");
  await expect(panel).toContainText("35件");
  await expect(panel).toContainText("未分類 25件");
  await expect(male).toContainText("+400%");
  await panel.getByText("エージェント用の分析メモ").click();
  await expect(panel.getByLabel("分析メモ")).toHaveValue(/2026-05-04 10:00〜12:00 JST/);
  await page.screenshot({ path: info.outputPath("pulse-attributes.png") });
  await panel.getByLabel("観測地点").selectOption("SYN_CAM_02");
  await expect(panel).toContainText("属性非対応");
  await expect(panel.getByText("男性")).toHaveCount(0);

  await page.getByRole("button", { name: "平日平均" }).click();
  await expect(panel).toContainText("「日付実測」で比較したい日を選んでください");
  expect(externalRequests).toEqual([]);
});

test("shares the age filter across map and two-site comparison without refetching by hour or age", async ({ page }, info) => {
  await page.setViewportSize({ width: 1280, height: 900 });
  const externalRequests = await intercept(page);
  const requests = [];
  // Supply two fully classified hours with different leading cameras, keeping the fixture's location metadata.
  await page.route(origin + "/pedestrian-counts?*", async route => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.has("dateFrom")) return route.fallback();
    const response = await route.fetch();
    const payload = await response.json();
    const id = query.get("locationId");
    requests.push(id);
    const items = ["SYN_CAM_01", "SYN_CAM_02", "SYN_CAM_03"].filter(site => !id || id === site).flatMap(locationId =>
      [10, 11].map(hourJst => ({
        ...payload.items[0], locationId, observedDateJst: query.get("dateTo"), hourJst, passingCount: 15,
        qualityFlag: "ok", age0Count: 0, age10Count: 0, age20Count: 2, age40Count: 0,
        age50Count: 0, age60Count: 0, age70PlusCount: 0,
        age30Count: locationId === "SYN_CAM_01" ? (hourJst === 10 ? 0 : 9) : 3,
      })));
    await route.fulfill({ response, json: { ...payload, items } });
  });
  await page.goto(origin + "/?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce");
  const filter = page.getByLabel("地図の年代");
  await filter.selectOption({ label: "30代" });
  const pin = page.locator('[data-location="SYN_CAM_01"]');
  await expect(pin).toHaveAttribute("aria-label", /30代 0 \(実測\)/);
  await expect(page.locator('[data-location="SYN_CAM_02"]')).toHaveAttribute("aria-label", /30代 属性非対応/);
  await page.getByRole("button", { name: "2地点を比較" }).click();
  const panel = page.getByRole("tabpanel", { name: "2 地点比較" });
  await panel.getByLabel("終了 JST").selectOption("12");
  const summary = panel.getByRole("table", { name: "2地点の延べ通過件数" });
  await expect(summary.getByRole("row", { name: /当日 9件 6件/ })).toBeVisible();
  await expect(panel.getByRole("row", { name: "10時台 0 3" })).toBeVisible();
  await expect(panel.getByRole("row", { name: "11時台 9 3" })).toBeVisible();
  await expect(panel).toContainText("有効 0/4日");
  await expect(panel).toContainText("少数の値");
  await expect(page.locator(".gauges")).toContainText("有効 1/2地点");
  await page.screenshot({ path: info.outputPath("pulse-age-pair.png") });
  await panel.getByLabel("開始 JST").selectOption("11");
  await expect(pin).toHaveAttribute("aria-label", /30代 9/);
  await panel.getByLabel("比較する年代").selectOption({ label: "20代" });
  await expect(filter.locator("option:checked")).toHaveText("20代");
  await expect(pin).toHaveAttribute("aria-label", /20代 2/);
  await expect(summary).toContainText("欠測");
  expect(requests.sort()).toEqual(["SYN_CAM_01", "SYN_CAM_03", null]);
  await panel.getByLabel("終了 JST").selectOption("12");
  await panel.getByLabel("比較地点").selectOption("SYN_CAM_02");
  await expect(summary).toContainText("属性非対応");
  await expect(panel.getByRole("row", { name: "11時台 2 —" })).toBeVisible();
  await page.getByRole("combobox", { name: "比較基準日", exact: true }).selectOption("2026-04-27");
  await page.getByRole("button", { name: "差分ピン", exact: true }).click();
  await expect(pin).toHaveAttribute("aria-label", /20代 0 · 0%/);
  await page.getByRole("button", { name: "パルス波紋", exact: true }).click();
  await filter.selectOption("");
  await expect(pin).toHaveAttribute("aria-label", "Synthetic CAM 01 20");
  expect(externalRequests).toEqual([]);
});
