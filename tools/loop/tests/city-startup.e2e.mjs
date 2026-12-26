import { expect, test } from "@playwright/test";
import { loadConversation } from "../conversation-fixture.mjs";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");
const city = /\/assets\/toyama-city-[\da-f]+\.json$/;
const startup = /\/(?:locations|map-bootstrap)(?:\?|$)/;
test.use({ serviceWorkers: "block" });

test("only the 3D view fetches the city, once and in parallel with the first API call", { tag: "@smoke" }, async ({ page }) => {
  let requests = 0;
  page.on("request", request => { if (city.test(request.url())) requests++; });
  const map = page.locator(".map-frame");
  await loadConversation(page, origin);
  await expect(map).toHaveAttribute("data-map-ready", "true");
  expect(requests).toBe(0);

  // Hold the API response so a serial implementation cannot pass by chance.
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(startup, async route => {
    await gate;
    await route.fallback();
  }, { times: 1 });
  try {
    await Promise.all([
      page.waitForRequest(startup, { timeout: 10_000 }),
      page.waitForRequest(city, { timeout: 10_000 }),
      page.goto(origin + "/?copilot=chat&motion=reduce", { waitUntil: "domcontentloaded" }),
    ]);
  } finally {
    release();
  }
  await expect(map).toHaveAttribute("data-map-ready", "true", { timeout: 15_000 });
  await expect(map).toHaveAttribute("data-basemap", "city-3d");
  expect(requests).toBe(1);
});

test("a failed city preload falls back to the grid and allows a manual retry", async ({ page }) => {
  await loadConversation(page, origin);
  const map = page.locator(".map-frame");
  await expect(map).toHaveAttribute("data-map-ready", "true");
  await page.route(city, route => route.fulfill({ status: 503, body: "" }), { times: 1 });
  await page.goto(origin + "/?copilot=chat&basemap=city-3d&motion=reduce");
  await expect(page.getByText("街並みデータを読み込めないためグリッドに切り替えました。")).toBeVisible();
  await expect(map).toHaveAttribute("data-basemap", "offline-grid");
  await page.locator(".basemap-menu summary").click();
  await page.getByRole("button", { name: "3D街並み" }).click();
  await expect(page.locator('.map-frame[data-basemap="city-3d"]')).toHaveAttribute("data-map-ready", "true", { timeout: 15_000 });
});
