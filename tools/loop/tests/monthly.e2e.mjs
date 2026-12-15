import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) throw new Error("Run via make verify");
test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 720 } });

test("prefetches the displayed month, reuses it for selected days and refreshes after a snapshot change", async ({ page }, info) => {
  await page.clock.setFixedTime(new Date("2026-05-04T01:00:00Z"));
  const queries = [];
  const external = [];
  let updated = false;
  let stale = true;
  await page.route("**/*", async route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin) { external.push(url.href); return route.abort(); }
    if (url.pathname === "/pedestrian-counts") queries.push(url.search);
    if (!updated || !["/health", "/pedestrian-dates", "/pedestrian-counts"].includes(url.pathname)) {
      return route.continue();
    }
    if (url.pathname === "/pedestrian-counts" && stale) {
      stale = false;
      return route.continue(); // A different Lambda environment still serves the old snapshot.
    }
    const response = await route.fetch();
    const json = await response.json();
    if (url.pathname === "/health") json.snapshotVersion = "updated";
    if (url.pathname === "/pedestrian-counts") {
      const day = json.items.find(row => row.locationId === "SYN_CAM_01" && row.observedDateJst === "2026-05-04");
      day.hours.find(([hour]) => hour === 10)[1] = 42;
    }
    await route.fulfill({ response, headers: { ...response.headers(), "x-snapshot-version": "updated" }, json });
  });
  await page.goto(origin + "/?basemap=offline-grid&date=2026-05-04&hour=10&motion=reduce");
  const marker = page.locator('[data-location="SYN_CAM_01"]');
  const day = date => page.locator(`.calendar-date[data-date="${date}"]`);
  await expect(marker).toHaveAccessibleName("Synthetic CAM 01 15");
  await day("2026-05-03").click();
  await expect(marker).toHaveAttribute("data-state", "zero");
  expect(queries).toEqual(["?month=2026-05"]);
  await page.getByRole("button", { name: "前の月" }).click();
  await expect.poll(() => queries).toEqual(["?month=2026-05", "?month=2026-04"]);
  await expect(page.locator(".date-line strong")).toHaveText("2026-05-03");
  await day("2026-04-27").click();
  await expect(page.locator(".date-line strong")).toHaveText("2026-04-27");
  await page.getByRole("combobox", { name: "表示する月" }).selectOption("2026-05");
  await day("2026-05-04").click();
  await expect(marker).toHaveAccessibleName("Synthetic CAM 01 15");
  expect(queries).toEqual(["?month=2026-05", "?month=2026-04"]);
  await page.screenshot({ path: info.outputPath("month-cache.png") });
  updated = true;
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
  await expect(page.getByRole("alert")).toContainText("配信版の切り替え中");
  await page.getByRole("button", { name: "人流を再取得" }).click();
  await expect(marker).toHaveAccessibleName("Synthetic CAM 01 42");
  expect(queries).toEqual(["?month=2026-05", "?month=2026-04", "?month=2026-05", "?month=2026-05"]);
  expect(external).toEqual([]);
});
