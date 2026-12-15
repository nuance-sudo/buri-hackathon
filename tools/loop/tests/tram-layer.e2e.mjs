import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) {
  throw new Error("Run Playwright via make verify (loopback analytics origin required).");
}

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-05-04T01:00:00Z"));
});

async function expectPopupInMap(popup, map) {
  await expect.poll(async () => {
    const [popupBox, mapBox] = await Promise.all([popup.boundingBox(), map.boundingBox()]);
    if (!popupBox || !mapBox) return null;
    return {
      top: popupBox.y - mapBox.y >= 8,
      bottom: mapBox.y + mapBox.height - (popupBox.y + popupBox.height) >= 8,
      left: popupBox.x - mapBox.x >= 8,
      right: mapBox.x + mapBox.width - (popupBox.x + popupBox.width) >= 8,
    };
  }).toEqual({ top: true, bottom: true, left: true, right: true });
}

test("shows scheduled TRAM service and straight-line access with no external traffic", async ({ page }, info) => {
  test.setTimeout(60_000);
  const traffic = { external: [], console: [], httpErrors: [] };
  page.on("console", (entry) => { if (entry.type() === "error") traffic.console.push(entry.text()); });
  page.on("pageerror", (error) => traffic.console.push(error.message));
  page.on("response", (response) => {
    if (response.status() >= 400) traffic.httpErrors.push(`${response.status()} ${response.url()}`);
  });
  await page.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.origin === origin) return route.continue();
    traffic.external.push(url.href);
    return route.abort();
  });

  // May 1 uses SYN_SPECIAL's weekday timetable. May 4 uses its holiday exception.
  await page.goto(origin + "/?basemap=offline-grid&date=2026-05-01&hour=10&motion=reduce");
  const map = page.getByRole("region", { name: "観測地点の地図" });
  const tram = page.locator(".tram-panel");
  const stop = map.locator('[data-tram-stop="SYN_STOP_01"]');
  await expect(map).toHaveAttribute("data-map-ready", "true", { timeout: 12_000 });
  await expect(map).toHaveAttribute("data-tram", "on");
  await expect(map).toHaveAttribute("data-tram-mode", "density");
  await expect(map).toHaveAttribute("data-tram-validity", "valid");
  await expect(map.locator("[data-location]")).toHaveCount(3);
  await expect(stop).toContainText("2本/時");
  await expect(stop.locator(".tram-meter")).toBeVisible();
  await expect(tram.locator(".tram-density-key span")).toHaveText(["0 点線", "4", "14", "25+ 本/時"]);
  const gauge = page.locator(".tram-gauge");
  await expect(gauge).toContainText("市内電車");
  await expect(gauge).toContainText("· 予定");
  await expect(gauge.locator("strong")).toHaveText("2 本/時");
  await expect(page.locator(".wave-tram").first()).toBeAttached();
  await tram.scrollIntoViewIfNeeded();
  await page.screenshot({ path: info.outputPath("tram-density.png") });

  await tram.getByRole("button", { name: "系統別カラー" }).click();
  await expect(map).toHaveAttribute("data-tram-mode", "systems");
  await expect(tram.getByRole("list", { name: "系統色の凡例" })).toContainText("幹線");
  await page.screenshot({ path: info.outputPath("tram-systems.png") });
  await tram.getByRole("button", { name: "ダイヤ密度グロー" }).click();
  await expect(map).toHaveAttribute("data-tram-mode", "density");
  const show = tram.getByRole("checkbox", { name: "路面電車（TRAM）を表示" });
  await show.uncheck();
  await expect(map).toHaveAttribute("data-tram", "off");
  await expect(stop).toHaveCount(0);
  await show.check();
  await expect(map).toHaveAttribute("data-tram", "on");

  await stop.click();
  const popup = map.locator(".tram-stop-popup");
  const popupFrame = map.locator(".maplibregl-popup:has(.tram-stop-popup)");
  await expect(popup).toContainText("10:00 JST · 予定 2本/時");
  await expect(popup).toContainText("SYN_SPECIAL · 2026-05-01 〜 2026-05-06");
  await expect(popup).toContainText("直線 111.2 m・徒歩目安 約 1.4 分");
  await expectPopupInMap(popupFrame, map);
  await page.screenshot({ path: info.outputPath("tram-popup.png") });

  // Pan the stop beyond the lower and right edges while its popup stays open.
  const mapBox = await map.boundingBox();
  await page.mouse.move(mapBox.x + 60, mapBox.y + 150);
  await page.mouse.down();
  await page.mouse.move(mapBox.x + mapBox.width - 20, mapBox.y + mapBox.height - 20, { steps: 8 });
  await page.mouse.up();
  await expect(popupFrame).toHaveCSS("translate", /\d+px -[1-9]/);
  await expectPopupInMap(popupFrame, map);
  await page.setViewportSize({ width: 960, height: 700 });
  await expectPopupInMap(popupFrame, map);

  const time = page.getByRole("slider", { name: "時間帯" });
  await time.press("ArrowRight");
  await time.press("ArrowRight");
  await expect(time).toHaveValue("12");
  await expect(popup).toContainText("12:00 JST · 予定 0本/時");
  await expectPopupInMap(popupFrame, map);
  await popupFrame.locator(".maplibregl-popup-close-button").click();
  await page.setViewportSize({ width: 1280, height: 800 });
  await map.getByRole("button", { name: "全地点フィット" }).click();
  await expect(stop).toContainText("0本/時");
  await expect(stop).toHaveAttribute("data-schedule", "zero");

  await map.locator('[data-location="SYN_CAM_01"]').click();
  const drawer = page.getByRole("complementary", { name: "地点詳細" });
  await expect(drawer.locator(".tram-summary")).toContainText("111.2 m");
  await drawer.getByRole("button", { name: "電車アクセスを開く" }).click();
  await expect(drawer.getByRole("tab", { name: "電車アクセス" })).toHaveAttribute("aria-selected", "true");
  await expect(drawer.getByRole("heading", { name: "最寄り電停（直線距離）" })).toBeVisible();
  for (const name of ["直線距離", "徒歩目安", "予定発車", "半径 250m"]) {
    await expect(drawer.getByRole("columnheader", { name })).toBeVisible();
  }
  const nearest = drawer.locator("tbody tr").first();
  await expect(nearest).toContainText("111.2 m");
  await expect(nearest).toContainText("約 1.4 分");
  await expect(nearest).toContainText("0本/時");
  await expect(nearest).toContainText("圏内");
  await page.screenshot({ path: info.outputPath("tram-access.png") });
  await nearest.getByRole("cell", { name: "111.2 m", exact: true }).click();
  await expect(popup).toContainText("12:00 JST · 予定 0本/時");
  await expectPopupInMap(popupFrame, map);
  await map.locator(".maplibregl-popup-close-button").click();
  const accessLine = tram.getByRole("checkbox", { name: "最寄り電停への直線アクセス線" });
  await expect(map).toHaveAttribute("data-tram-access", "off");
  await accessLine.check();
  await expect(map).toHaveAttribute("data-tram-access", "on");

  await page.getByRole("button", { name: "平日平均" }).click();
  await expect(tram.locator(".tram-reference")).toHaveText("参照 2026-05-01（平日予定）");
  await expect(gauge).toContainText("参照 2026-05-01（平日予定）");
  await page.getByRole("button", { name: "土日祝平均" }).click();
  await expect(tram.locator(".tram-reference")).toHaveText("参照 2026-05-04（土日祝予定）");
  await expect(gauge).toContainText("参照 2026-05-04（土日祝予定）");
  await expect(map).toHaveAttribute("data-tram-validity", "valid");

  await page.getByRole("button", { name: "日付実測" }).click();
  await page.locator('.calendar-date[data-date="2026-05-04"]').click();
  await map.getByRole("button", { name: /^イベント開催地/ }).click();
  const venuePopup = map.locator(".maplibregl-popup").filter({ hasText: "Synthetic Event 1" });
  await expectPopupInMap(venuePopup, map);
  expect(traffic).toEqual({ external: [], console: [], httpErrors: [] });
});
