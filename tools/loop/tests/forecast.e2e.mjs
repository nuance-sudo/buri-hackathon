import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) throw new Error("Run via make verify");
const target = origin + "/?view=forecast&basemap=offline-grid&hour=10&motion=reduce";
test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });

const series = value => Array(24).fill(value);
function syntheticDay(day, previous, pending) {
  const issuedAt = previous + "T21:10:00+09:00";
  return {
    day, primary: "chronos_base",
    models: [
      { id: "latest", label: "発行版", issuedAt, version: "synthetic-base" },
      { id: "chronos_mini", label: "Chronos-3 Mini", issuedAt, version: "synthetic-mini" },
    ],
    sites: ["01", "02", "03"].map((id, i) => ({
      locationId: "SYN_CAM_" + id,
      observations: pending ? null : series([0, 10, null][i]),
      predictions: { latest: series([0, 12, null][i]), chronos_mini: series([7, 9, null][i]) },
    })),
  };
}

test("switches forecast days, models, time and sites and separates pending, missing and zero", async ({ page }, info) => {
  const external = [];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.href); return route.abort(); }
    if (url.pathname !== "/forecast") return route.continue();
    return route.fulfill({ json: { days: [
      syntheticDay("2026-05-05", "2026-05-04", true),
      syntheticDay("2026-05-04", "2026-05-03", false),
    ] } });
  });
  await page.goto(target + "&date=2026-05-06");
  await expect(page.getByRole("heading", { name: /2026-05-06 · 予測未発行/ })).toBeVisible();
  await page.getByRole("button", { name: "2026-05-05 の予測を開く" }).click();
  await expect(page.locator(".classification")).toHaveText("合成データ");
  await expect(page.locator('[data-map-ready=true]')).toBeVisible();
  await expect(page.locator(".forecast-count")).toHaveText("0 人");
  await expect(page.locator(".forecast-pair")).toContainText("未到着");
  await expect(page.locator('[data-location="SYN_CAM_01"]')).toHaveAccessibleName("Synthetic CAM 01 予測 0");
  const forecast = page.locator(".forecast-line");
  const observed = page.locator(".observed-line");
  await expect(forecast).not.toHaveCSS("stroke-dasharray", "none");
  await expect(observed).toHaveCount(0);
  await expect(page.locator(".forecast-timeline .forecast-key")).toHaveCSS("border-top-style", "dashed");
  await expect(page.locator(".forecast-timeline .observed-key")).toHaveCSS("border-top-style", "solid");
  await expect(page.locator('[data-location="SYN_CAM_01"] .site-label')).toHaveCSS("border-top-style", "dashed");
  await expect(page.locator('[data-location="SYN_CAM_03"] .site-label')).toHaveCSS("border-top-style", "solid");
  await page.getByRole("button", { name: "Chronos-3 Mini" }).click();
  await expect(page.locator(".forecast-count")).toHaveText("7 人");
  await page.getByRole("slider", { name: "予測時刻" }).press("ArrowRight");
  await expect(page.locator(".forecast-map-title")).toContainText("11時台");
  await page.locator('[data-location="SYN_CAM_02"]').click();
  await expect(page.locator(".forecast-count")).toHaveText("9 人");
  await page.getByRole("button", { name: "予測 − 実測" }).click();
  await expect(page.locator(".forecast-map-title")).toContainText("実測未到着");
  await page.getByLabel("予測対象日").selectOption("2026-05-04");
  await page.getByLabel("予測地点").selectOption("SYN_CAM_01");
  // At equal values, draw the dashed line last so the solid line shows through the gaps.
  await expect(observed).toHaveCSS("stroke-dasharray", "none");
  await expect(observed).not.toHaveCSS("stroke", await forecast.evaluate(el => getComputedStyle(el).stroke));
  await expect(page.locator(".observed-line ~ .forecast-line")).toHaveAttribute("d", await observed.getAttribute("d"));
  await page.getByLabel("予測地点").selectOption("SYN_CAM_02");
  await page.getByRole("button", { name: "実測", exact: true }).click();
  const marker = page.locator('[data-location="SYN_CAM_02"]');
  await expect(marker).toHaveAccessibleName("Synthetic CAM 02 実測 10");
  await expect(marker.locator(".site-label")).toHaveCSS("border-top-style", "solid");
  await page.screenshot({ path: info.outputPath("forecast-observed.png") });
  await page.getByRole("button", { name: "予測 − 実測" }).click();
  await expect(page.locator('[data-location="SYN_CAM_02"]')).toHaveAttribute("data-change","up");
  await expect(page.locator(".forecast-pair")).toContainText("+2 人");
  await page.getByText("実測との照合", { exact: false }).first().click();
  await expect(page.getByRole("table", { name: "モデル別精度" })).toContainText("20%");
  await page.screenshot({ path: info.outputPath("forecast.png") });
  await page.getByLabel("予測地点").selectOption("SYN_CAM_03");
  await expect(page.locator(".forecast-pair")).toContainText("欠測");
  await expect(page.locator(".forecast-count")).toHaveText("予測なし");
  expect(external).toEqual([]);
});

test("a local preview with no forecast can still open PULSE", async ({ page }) => {
  await page.goto(target);
  await expect(page.getByRole("status")).toContainText("予測未発行");
  await page.getByRole("button", { name: /人流・路面電車/ }).click();
  await expect(page.getByRole("heading", { name: "人流の鼓動を可視化" })).toBeVisible();
});
