import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) throw new Error("Run via make verify");
const target = origin + "/?basemap=offline-grid&hour=10&motion=reduce";
test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 800 } });

const series = value => Array(24).fill(value);
function syntheticDay(day, previous, pending) {
  const issuedAt = previous + "T21:10:00+09:00";
  return {
    day, primary: "chronos_base", publishedAs: "outlook",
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

test("shares a single calendar and map with adjusted Base, keeping missing, pending and zero distinct", async ({ page }, info) => {
  const external = [];
  await page.route("**/*", route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.href); return route.abort(); }
    if (url.pathname !== "/forecast") return route.continue();
    return route.fulfill({ json: { days: [
      syntheticDay("2026-05-07", "2026-05-06", true),
      syntheticDay("2026-05-04", "2026-05-03", false),
    ] } });
  });
  await page.clock.setFixedTime(new Date("2026-05-06T15:05:00Z"));
  await page.goto(target);
  await expect(page.locator(".date-line strong")).toHaveText("2026-05-07");
  await expect(page.locator('.calendar-date[aria-current="date"]')).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".section-switch")).toHaveCount(0);
  await expect(page.locator(".forecast-map-title")).toContainText("Chronos-3 Base");
  await expect(page.getByText(/モデル比較|Chronos-3 Mini/)).toHaveCount(0);
  await expect(page.locator(".map-frame")).toHaveAttribute("data-tram", "on");
  const canvas = await page.locator("canvas.maplibregl-canvas").elementHandle();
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
  await page.getByRole("slider", { name: "予測時刻" }).press("ArrowRight");
  await expect(page.locator(".forecast-map-title")).toContainText("11時台");
  await page.locator('[data-location="SYN_CAM_02"]').click();
  await expect(page.locator(".forecast-count")).toHaveText("12 人");
  await page.getByRole("button", { name: "予測 − 実測" }).click();
  await expect(page.locator(".forecast-map-title")).toContainText("実測未到着");
  await page.locator('.calendar-date[data-date="2026-05-04"]').click();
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
  await expect(page.getByRole("table", { name: "日別の予測精度" })).toContainText("20%");
  await page.screenshot({ path: info.outputPath("forecast.png") });
  await page.getByLabel("予測地点").selectOption("SYN_CAM_03");
  await expect(page.locator(".forecast-pair")).toContainText("欠測");
  await expect(page.locator(".forecast-count")).toHaveText("予測なし");
  await page.locator('.calendar-date[data-date="2026-05-03"]').click();
  await expect(page.locator(".timeline")).toBeVisible();
  await expect(page.locator(".forecast-panel")).toHaveCount(0);
  await page.getByRole("button", { name: "今日", exact: true }).click();
  await expect(page.locator(".forecast-map-title")).toContainText("11時台");
  await expect(page.getByLabel("予測地点")).toHaveValue("SYN_CAM_03");
  expect(await canvas.evaluate(el => el.isConnected)).toBe(true);
  expect(external).toEqual([]);
});

test("starts on today in Japan even outside the snapshot and honors explicit dates", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-12-31T15:01:00Z"));
  await page.goto(target);
  await expect(page.locator(".forecast-note")).toContainText("実測未着");
  await expect(page.getByLabel("表示する月")).toHaveValue("2027-01");
  await expect(page.locator('.calendar-date[aria-pressed="true"]')).toHaveAttribute("data-date", "2027-01-01");
  await expect(page.locator(".map-frame")).toHaveCount(1);
  await page.goto(target + "&date=2026-05-04&view=forecast");
  await expect(page.locator(".date-line strong")).toHaveText("2026-05-04");
  await expect(page.locator(".forecast-note")).toContainText("予測未発行");
  const first = page.locator('[data-location="SYN_CAM_01"]');
  await expect(first).toHaveAccessibleName("Synthetic CAM 01 15");

  // The same camera reading remains available before a forecast evaluation has been written.
  await page.route("**/forecast", route => route.fulfill({ json: {
    days: [syntheticDay("2026-05-04", "2026-05-03", true)],
  } }));
  await page.reload();
  await page.getByRole("button", { name: "実測", exact: true }).click();
  await expect(first).toHaveAccessibleName("Synthetic CAM 01 実測 15");
  await expect(page.locator(".forecast-pair")).toContainText("15 人");
  await expect(page.locator(".forecast-scores")).toContainText("0 枠");
});
