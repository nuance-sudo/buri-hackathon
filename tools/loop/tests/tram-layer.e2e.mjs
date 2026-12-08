import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) {
  throw new Error("Run Playwright via make verify (loopback analytics origin required).");
}

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });

test("shows scheduled TRAM service and straight-line access with no external traffic", async ({ page }, info) => {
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
  await expect(map).toHaveAttribute("data-map-ready", "true");
  await expect(map).toHaveAttribute("data-tram", "on");
  await expect(map).toHaveAttribute("data-tram-mode", "density");
  await expect(map).toHaveAttribute("data-tram-validity", "valid");
  await expect(map.locator("[data-location]")).toHaveCount(3);
  await expect(stop).toContainText("2本/時");
  await expect(stop.locator(".tram-meter")).toBeVisible();
  await expect(tram).toContainText("実乗客数・実運行実績ではありません");
  await expect(tram).toContainText("GTFS 版 SYN_SPECIAL");
  await expect(page.locator(".tram-gauge")).toContainText("市内電車（予定）");
  await expect(page.locator(".tram-gauge")).toContainText("GTFS予定 · 非乗客数");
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
  await expect(popup).toContainText("10:00 JST · 予定発車 2本/時");
  await expect(popup).toContainText("SYN_SPECIAL · 2026-05-01 〜 2026-05-06");
  await expect(popup).toContainText("実乗客数・実運行実績ではありません");
  await expect(popup).toContainText("直線距離 111.2 m");
  await page.screenshot({ path: info.outputPath("tram-popup.png") });
  await map.locator(".maplibregl-popup-close-button").click();
  const time = page.getByRole("slider", { name: "時間帯" });
  await time.press("ArrowRight");
  await time.press("ArrowRight");
  await expect(time).toHaveValue("12");
  await expect(stop).toContainText("0本/時");
  await expect(stop).toHaveAttribute("data-schedule", "zero");

  await map.locator('[data-location="SYN_CAM_01"]').click();
  const drawer = page.getByRole("complementary", { name: "地点詳細" });
  await expect(drawer.locator(".tram-summary")).toContainText("111.2 m");
  await drawer.getByRole("button", { name: "電車アクセスを開く" }).click();
  await expect(drawer.getByRole("tab", { name: "電車アクセス" })).toHaveAttribute("aria-selected", "true");
  await expect(drawer.getByRole("note")).toContainText("直線距離圏（実徒歩圏ではありません）");
  await expect(drawer.getByRole("note")).toContainText("Haversine 直線距離");
  const nearest = drawer.locator("tbody tr").first();
  await expect(nearest).toContainText("111.2 m");
  await expect(nearest).toContainText("約 1.4 分");
  await expect(nearest).toContainText("0本/時");
  await expect(nearest).toContainText("圏内");
  await expect(drawer).toContainText("実乗客数・実運行実績ではありません");
  await page.screenshot({ path: info.outputPath("tram-access.png") });
  await nearest.getByRole("cell", { name: "111.2 m", exact: true }).click();
  await expect(popup).toContainText("12:00 JST · 予定発車 0本/時");
  await map.locator(".maplibregl-popup-close-button").click();
  await tram.getByRole("checkbox", { name: "最寄り電停への直線アクセス線" }).check();
  await expect(map.getByRole("note")).toContainText("徒歩目安 80 m/分 · 実徒歩圏とは異なります");

  await page.getByRole("button", { name: "平日平均" }).click();
  await expect(tram.locator(".tram-reference")).toContainText("2026-05-01（平日予定）");
  await expect(tram.locator(".tram-reference")).toContainText("人流の実測平均とは別に、基準日の予定値");
  await expect(page.locator(".tram-gauge")).toContainText("2026-05-01（平日予定）");
  await page.getByRole("button", { name: "土日祝平均" }).click();
  await expect(tram.locator(".tram-reference")).toContainText("2026-05-04（土日祝予定）");
  await expect(map).toHaveAttribute("data-tram-validity", "valid");
  expect(traffic).toEqual({ external: [], console: [], httpErrors: [] });
});
