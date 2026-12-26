import { createServer, request } from "node:http";
import { expect, test } from "@playwright/test";

const upstream = new URL(process.env.LOOP_ANALYTICS_URL);
if (upstream.protocol !== "http:" || upstream.hostname !== "127.0.0.1") {
  throw new Error("Run Playwright via make verify (loopback analytics origin required).");
}

const query = "?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce";
test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 720 } });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-05-04T01:00:00Z"));
});

async function track(page, origin) {
  const state = { external: [], console: [], httpErrors: [] };
  page.on("console", (entry) => { if (entry.type() === "error") state.console.push(entry.text()); });
  page.on("pageerror", (error) => state.console.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) state.httpErrors.push(`${response.status()} ${response.url()}`);
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    state.external.push(url.href);
    return route.abort();
  });
  return state;
}

async function open(page, target = upstream.href) {
  await page.goto(target + query);
  await expect(page.locator('[data-map-ready="true"] canvas.maplibregl-canvas')).toBeVisible();
  await expect(page.getByRole("button", { name: "Synthetic CAM 01 15", exact: true })).toBeVisible();
}

test("draws MapLibre offline and updates time, missing states, profiles and both display modes", { tag: "@smoke" }, async ({ page }, info) => {
  const traffic = await track(page, upstream.origin);
  await open(page);
  const frame = page.getByRole("region", { name: "観測地点の地図" });
  await expect(frame).toHaveAttribute("data-basemap", "offline-grid");
  await expect(frame).toHaveAttribute("data-motion", "reduce");
  await expect(frame.locator("[data-location]")).toHaveCount(3);
  // Selected date 2026-05-04 shows Synthetic Event 1 in the calendar summary & its venue pin on the map
  await expect(page.getByText("Synthetic Event 1")).toBeVisible();
  await expect(page.locator('[data-venue="SYN_VEN_01"]')).toBeVisible();
  // Labels stay in the same anchored position when scrubbing the hour slider
  const labelBefore = await frame.locator('[data-location="SYN_CAM_01"] .site-label').evaluate((el) => el.style.translate);
  await page.screenshot({ path: info.outputPath("pulse-map.png") });

  const time = page.getByRole("slider", { name: "時間帯" });
  await time.press("ArrowRight");
  await expect(time).toHaveValue("11");
  const labelAfter = await frame.locator('[data-location="SYN_CAM_01"] .site-label').evaluate((el) => el.style.translate);
  expect(labelAfter).toBe(labelBefore);
  await expect(frame.locator('[data-location="SYN_CAM_02"]')).toHaveAttribute("data-state", "zero");
  const calDay = page.locator('.calendar-grid button.calendar-date[data-date="2026-05-03"]');
  await expect(calDay).toBeVisible();
  await calDay.click();
  await expect(calDay).toHaveAttribute("aria-pressed", "true");
  await expect(frame.locator('[data-location="SYN_CAM_01"]')).toHaveAttribute("data-state", "zero");
  await expect(frame.locator('[data-location="SYN_CAM_02"]')).toHaveAttribute("data-state", "missing");
  await expect(frame.getByRole("button", { name: "Synthetic CAM 01 0 (実測)", exact: true })).toBeVisible();
  await expect(frame.getByRole("button", { name: "Synthetic CAM 02 未計測", exact: true })).toBeVisible();

  await page.getByRole("button", { name: "平日平均" }).click();
  await expect(page.locator(".date-line strong")).toHaveText("平日平均");
  await page.getByRole("button", { name: "土日祝平均" }).click();
  await expect(page.locator(".date-line strong")).toHaveText("土日祝平均");
  await page.locator(".date-card summary").click();
  for (const [mode, label] of [["difference", "差分ピン"], ["pulse", "パルス波紋"]]) {
    await page.getByRole("button", { name: label, exact: true }).click();
    await expect(frame).toHaveAttribute("data-mode", mode);
    if (mode === "difference") await expect(page.getByText(/土日祝平均 − 平日平均/)).toBeVisible();
  }
  await expect(page.getByRole("group", { name: "表示モード" }).getByRole("button")).toHaveCount(2);
  await expect(page.getByRole("group", { name: "地図の視点" })).toHaveCount(0);
  await frame.locator(".basemap-menu summary").click();
  await expect(frame.locator(".basemap-options button")).toHaveText(["3D街並み", "航空写真"]);
  await frame.locator(".basemap-menu summary").click();
  await expect(page.getByRole("button", { name: "00–23時" })).toHaveCount(0);
  await expect(time).toHaveAttribute("min", "5");
  const clock = page.locator(".playback-clock");
  const speed = page.getByLabel("再生速度（選択範囲の一周時間）");
  await expect(clock).toHaveText("11:00:00");
  await expect(speed.locator("option:checked")).toHaveText("1周 95分");
  await speed.selectOption("30");
  await page.getByRole("button", { name: "再生", exact: true }).click();
  await expect(clock).not.toHaveText("11:00:00");
  await page.getByRole("button", { name: "停止", exact: true }).click();
  expect(traffic).toEqual({ external: [], console: [], httpErrors: [] });
});

test("opens camera context, compares radii and places, and toggles the extensions", async ({ page }, info) => {
  const traffic = await track(page, upstream.origin);
  await open(page);
  await page.getByRole("button", { name: "Synthetic CAM 01 15", exact: true }).click();
  const drawer = page.getByRole("complementary", { name: "地点詳細" });
  await expect(drawer.getByText(/^被覆率 68%（/)).toBeVisible();
  await expect(drawer.getByRole("img", { name: "R3〜R7 の按分人口推移" })).toBeVisible();
  await expect(drawer.getByText("道路総延長")).toBeVisible();
  await expect(drawer.getByText("車アクセス＆市営駐車場")).toHaveCount(0);
  await drawer.getByRole("button", { name: "500m", exact: true }).click();
  await expect(drawer.getByText(/^被覆率 77%（/)).toBeVisible();
  await page.screenshot({ path: info.outputPath("pulse-context.png") });
  await drawer.getByRole("tab", { name: "2 地点比較" }).click();
  await expect(drawer.getByText(/差分 -3 件/)).toBeVisible();
  await expect(drawer.getByText("Overture POI", { exact: true })).toBeVisible();
  await expect(page.locator('[data-location="SYN_CAM_03"]')).toHaveAttribute("data-focus", "comparison");
  await drawer.getByLabel("比較地点").selectOption("SYN_CAM_02");
  await expect(drawer.getByText(/差分 \+3 件/)).toBeVisible();
  await expect(page.locator('[data-location="SYN_CAM_02"]')).toHaveAttribute("data-focus", "comparison");
  // A selected comparison camera should land in the part of the map visible beside the drawer.
  const canvas = page.locator("canvas.maplibregl-canvas");
  const visibleCenter = async id => {
    const [mapBox, panel, pin] = await Promise.all([
      canvas.boundingBox(), drawer.boundingBox(), page.locator(`[data-location="${id}"]`).boundingBox(),
    ]);
    if (!mapBox || !panel || !pin) return Infinity;
    return Math.hypot(pin.x + pin.width / 2 - (mapBox.x + Math.min(panel.x, mapBox.x + mapBox.width)) / 2,
      pin.y + pin.height / 2 - (mapBox.y + mapBox.height / 2));
  };
  await expect.poll(() => visibleCenter("SYN_CAM_02")).toBeLessThan(4);
  // Below the side-by-side breakpoint the panel overlaps the map.
  await page.setViewportSize({ width: 1180, height: 720 });
  await expect.poll(async () => (await canvas.boundingBox())?.width).toBeGreaterThan(700);
  await drawer.getByLabel("主地点").selectOption("SYN_CAM_03");
  await expect.poll(() => visibleCenter("SYN_CAM_03")).toBeLessThan(4);
  await drawer.getByRole("button", { name: "詳細を閉じる" }).click();

  const frame = page.locator("[data-map-ready]");
  await expect(frame).toHaveAttribute("data-ring", "on");
  const ringToggle = page.getByRole("checkbox", { name: "選択地点の集計圏リング" });
  await expect(ringToggle).toBeChecked();
  await ringToggle.uncheck();
  await expect(frame).toHaveAttribute("data-ring", "off");
  await ringToggle.check();
  await expect(frame).toHaveAttribute("data-ring", "on");
  expect(traffic).toEqual({ external: [], console: [], httpErrors: [] });
});

test("loads every local asset and API via a SageMaker proxy prefix", async ({ page }, info) => {
  const prefix = "/jupyterlab/default/proxy/4174/";
  const proxy = createServer((incoming, response) => {
    const url = incoming.url ?? "";
    if (!url.startsWith(prefix)) { response.writeHead(404).end(); return; }
    const forwarded = request(upstream, {
      path: "/" + url.slice(prefix.length), method: incoming.method, headers: { ...incoming.headers, host: upstream.host },
    }, (result) => { response.writeHead(result.statusCode, result.headers); result.pipe(response); });
    forwarded.on("error", () => { response.writeHead(502).end(); });
    incoming.pipe(forwarded);
  });
  await new Promise((ready, reject) => { proxy.once("error", reject); proxy.listen(0, "127.0.0.1", ready); });
  const origin = `http://127.0.0.1:${proxy.address().port}`;
  try {
    const traffic = await track(page, origin);
    await open(page, origin + prefix);
    await page.getByRole("button", { name: "都市プロファイル／詳細を開く" }).click();
    await expect(page.getByText("R3〜R7 5 年推移")).toBeVisible();
    await page.screenshot({ path: info.outputPath("pulse-proxy.png") });
    expect(traffic).toEqual({ external: [], console: [], httpErrors: [] });
  } finally {
    proxy.closeAllConnections();
    await new Promise((resolve) => proxy.close(resolve));
  }
});
