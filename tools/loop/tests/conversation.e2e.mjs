import { expect, test } from "@playwright/test";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");
const current = "2026-06-13",
  previous = "2026-06-06";

test.use({ serviceWorkers: "block", viewport: { width: 1280, height: 900 } });

test.beforeEach(async ({ page }) => {
  // Synthetic coordinates, totals and classifications. No live data or external tiles.
  const sites = Array.from({ length: 27 }, (_, i) => ({
    locationId: String(i + 1).padStart(2, "0"),
    displayName: "Synthetic " + (i + 1),
    latitude: 36.69 + i * 0.0004,
    longitude: 137.21 + (i % 4) * 0.001,
    areaId: i < 13 ? "1" : "2",
    supportsAttributes: true,
  }));
  const venue = { ...sites[16], locationId: "event", displayName: "Synthetic venue" };
  const events = [
    {
      eventId: "demo",
      eventName: "合成スゴ技",
      venueLocationId: "event",
      sessions: [{ dateJst: current, startTimeJst: "10:30:00", endTimeJst: "16:00:00" }],
    },
  ];
  await page.route("**/*", async (route) => {
    const { origin: host, pathname, searchParams } = new URL(route.request().url());
    if (host !== origin) return route.abort();
    if (pathname === "/" || pathname.startsWith("/assets/")) return route.continue();
    const date = searchParams.get("dateFrom");
    const reads = sites.flatMap((site) =>
      [11, 12, 13, 14].map((hour) => {
        const age = site.locationId === "09" ? [3, 5, 12, 8][hour - 11] : 6;
        return {
          observedDateJst: date,
          hourJst: hour,
          locationId: site.locationId,
          qualityFlag: "ok",
          passingCount: date === previous ? 100 : 120,
          age30Count: age,
          age0Count: 0,
          age10Count: 0,
          age20Count: 0,
          age40Count: 0,
          age50Count: 0,
          age60Count: 0,
          age70PlusCount: 0,
          maleCount: 10,
          femaleCount: 5,
        };
      }),
    );
    const items =
      {
        "/events": events,
        "/locations": { camera: sites, event_venue: [venue], tram_stop: [] }[searchParams.get("locationType")],
        "/pedestrian-counts": reads,
      }[pathname] ?? [];
    return route.fulfill({
      json: { items, dataClassification: "synthetic_fixture" },
      headers: { "x-snapshot-version": "test" },
    });
  });
  await page.goto(origin + "/?copilot=chat&basemap=offline-grid&motion=reduce");
});

async function send(page, text) {
  const field = page.getByRole("textbox", { name: "メッセージ" });
  await field.fill(text);
  await field.press("Enter");
  const response = page.locator(".msg-turn").last();
  await expect(response.locator(".msg-user")).toHaveText(text);
  return response.locator(".msg-answer");
}

test("a draft leaves the map fixed, then time comparison and analysis use the same observations", async ({ page }) => {
  const field = page.getByRole("textbox", { name: "メッセージ" });
  const clock = page.getByRole("slider", { name: "地図の時刻", exact: true });
  await field.fill("富山駅と総曲輪の30代を12時から14時台までの合計で比較");
  await expect(page.locator(".msg-preview")).toContainText("25 件");
  await expect(clock).toHaveValue("11");
  await field.press("Enter");
  await expect(clock).toHaveValue("12");
  await expect(page.locator('[data-location="09"]')).toHaveAccessibleName(/30代 25$/);
  await expect(await send(page, "1時間だけ出店するならどこで何時？")).toContainText("13時台が最多の12件");
  const table = await send(page, "12時と13時を比較して");
  await expect(table).toContainText("+7件");
  await table.getByRole("button", { name: "12時台を地図に表示" }).click();
  await expect(clock).toHaveValue("12");
  await expect(page.locator('[data-location="09"]')).toHaveAccessibleName(/30代 5$/);
  await expect(await send(page, "女性だけ")).toContainText("5 件");
});

test("clarifications preserve the last committed time and the next turn can finish the task", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(await send(page, "中央通りの13時を前週と比較")).toContainText("20件多かった");
  await expect(await send(page, "何％増えた？")).toContainText("20％増");
  await expect(await send(page, "試食を5%分用意")).toContainText("目安は6個");
  await send(page, "富山駅周辺の13時のランキング");
  await expect(await send(page, "その中で一番少ないところは？")).toContainText("上位5地点と");
  await expect(page.locator(".simple-time input")).toHaveValue("13");
  await expect(await send(page, "上位5地点")).toContainText("最少の120件");
  await expect(await send(page, "実際の乗降人数は？")).toContainText("分かりません");
});
