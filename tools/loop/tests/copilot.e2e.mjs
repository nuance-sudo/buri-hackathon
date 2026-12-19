import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin ?? "")) {
  throw new Error("Run Playwright via make verify (loopback analytics origin required).");
}

const date = "2026-05-04";
const url = origin + "/?copilot=1&basemap=offline-grid&date=" + date + "&hour=10&motion=reduce";

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });

test.beforeEach(async ({ page }) => {
  await page.clock.setFixedTime(new Date("2026-05-04T01:00:00Z"));
});

async function restrictToLoopback(page) {
  const externalRequests = [];
  await page.route("**/*", (route) => {
    const target = new URL(route.request().url());
    if (target.origin !== origin) {
      externalRequests.push(target.href);
      return route.abort();
    }
    return route.continue();
  });
  return externalRequests;
}

async function mockAgeCounts(page) {
  // Keep the monthly readings, location metadata and provenance from the live fixture.
  // Supply a fully comparable five-hour window with a unique peak at 12 JST.
  const readings = {
    SYN_CAM_01: [4, 18, 6, 5, 3],
    SYN_CAM_03: [5, 11, 8, 7, 4],
  };
  await page.route(origin + "/pedestrian-counts?*", async route => {
    const query = new URL(route.request().url()).searchParams;
    if (!query.has("dateFrom")) return route.fallback();
    const response = await route.fetch();
    const payload = await response.json();
    const id = query.get("locationId");
    const items = Object.entries(readings).filter(([locationId]) => !id || id === locationId)
      .flatMap(([locationId, counts]) => counts.map((count, index) => ({
        ...payload.items[0],
        locationId,
        observedDateJst: date,
        hourJst: index + 11,
        passingCount: 30,
        qualityFlag: "ok",
        age0Count: 0,
        age10Count: 0,
        age20Count: 2,
        age30Count: count,
        age40Count: 0,
        age50Count: 0,
        age60Count: 0,
        age70PlusCount: 0,
      })));
    await route.fulfill({ response, json: { ...payload, items } });
  });
}

test("the copilot switches the map to the comparable age peak and can undo it", async ({ page }, info) => {
  const externalRequests = await restrictToLoopback(page);
  await mockAgeCounts(page);
  await page.goto(url);
  const first = page.locator('[data-location="SYN_CAM_01"]');
  const second = page.locator('[data-location="SYN_CAM_03"]');
  const time = page.getByRole("slider", { name: "地図の時刻", exact: true });
  await expect(page.getByLabel("地図の表示設定", { exact: true })).toBeHidden();
  await expect(first).toHaveAccessibleName("Synthetic CAM 01 15");
  await expect(time).toHaveValue("10");

  await page.getByRole("button", { name: "地図に聞く", exact: true }).click();
  await page.getByRole("button", { name: "30代のピークは？", exact: true }).click();
  await expect(time).toHaveValue("12");
  await expect(first).toHaveAccessibleName(/Synthetic CAM 01.*30代 18$/);
  await expect(second).toHaveAccessibleName(/Synthetic CAM 03.*30代 11$/);
  await page.screenshot({ path: info.outputPath("copilot-peak.png"), fullPage: true });

  await page.getByRole("button", { name: "元に戻す", exact: true }).click();
  await expect(time).toHaveValue("10");
  await expect(first).toHaveAccessibleName("Synthetic CAM 01 15");
  expect(externalRequests).toEqual([]);
});

test("the copilot keeps the current map when the age readings cannot be compared", async ({ page }) => {
  const externalRequests = await restrictToLoopback(page);
  await page.goto(url);
  const time = page.getByRole("slider", { name: "地図の時刻", exact: true });
  const first = page.locator('[data-location="SYN_CAM_01"]');
  await expect(first).toHaveAccessibleName("Synthetic CAM 01 15");
  await expect(time).toHaveValue("10");

  await page.getByRole("button", { name: "地図に聞く", exact: true }).click();
  await page.getByRole("button", { name: "30代のピークは？", exact: true }).click();
  await expect(page.getByText("比較できません")).toBeVisible();
  await expect(time).toHaveValue("10");
  await expect(first).toHaveAccessibleName("Synthetic CAM 01 15");
  expect(externalRequests).toEqual([]);
});

test("a zero with unknown measurement status cannot establish a peak", async ({ page }) => {
  const externalRequests = await restrictToLoopback(page);
  await page.route(origin + "/pedestrian-counts?month=*", async route => {
    const response = await route.fetch();
    const payload = await response.json();
    const items = ["SYN_CAM_01", "SYN_CAM_03"].map(locationId => ({
      locationId, observedDateJst: date, hours: [10, 11, 12, 13, 14, 15].map(h =>
        [h, 0, h === 13 ? "all_zero_unannotated" : "ok", null]),
    }));
    await route.fulfill({ response, json: { ...payload, items } });
  });
  await page.goto(url);
  await page.getByRole("button", { name: "地図に聞く" }).click();
  await page.getByRole("button", { name: "今の2地点を比較" }).click();
  await expect(page.locator(".pulse-copilot dd")).toHaveText(["0 件", "0 件"]);
  await page.getByRole("button", { name: "全体のピークは？" }).click();
  await expect(page.locator(".pulse-copilot article")).toContainText("13時台に有効な値がありません");
  await expect(page.getByRole("slider", { name: "地図の時刻" })).toHaveValue("10");
  expect(externalRequests).toEqual([]);
});
