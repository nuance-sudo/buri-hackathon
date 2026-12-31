import { expect, test } from "@playwright/test";
import { loadConversation } from "../conversation-fixture.mjs";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");

for (const width of [1280, 390]) {
  test(`イベントカードから開催日と会場を地図に表示する (${width}px) @smoke`, async ({ page }) => {
    await page.setViewportSize({ width, height: 840 });
    await page.clock.setFixedTime(new Date("2026-06-13T12:00:00+09:00"));
    await loadConversation(page, origin, { fullDay: true, extraDates: ["2026-04-11"] });
    await page.getByRole("button", { name: "まちの動き", exact: true }).click();
    await page.getByRole("button", { name: "入力サポート", exact: true }).click();

    const map = page.getByRole("region", { name: "観測地点の地図" });
    await expect(map).toHaveAttribute("data-map-ready", "true");
    const site = map.locator('.map-point[data-location="04"]');
    const before = await site.boundingBox();
    const ask = page.getByLabel("人通りを調べる");
    await ask.fill("4月11日のイベント");
    const card = page.locator(".as-events article").filter({ hasText: "環水花火" });
    await expect(card).toContainText("富岩運河環水公園");
    await card.getByRole("button", { name: "地図で見る" }).click();

    const date = page.getByLabel("表示日", { exact: true });
    await expect(date).toHaveValue("2026-04-11");
    await expect(ask).toBeHidden();
    const mode = page.getByRole("banner").getByText("イベントのみ", { exact: true });
    await expect(mode).toBeVisible();
    await expect(mode).toBeInViewport({ ratio: 1 });
    const controls = page.getByRole("region", { name: "地図の時間操作" });
    const status = controls.locator("span");
    await expect(status).toHaveText("開催エリアを表示中");
    if (width <= 520) {
      // モバイルでは案内文の位置を操作ボタンに使う。
      await expect(status).toBeHidden();
      for (const name of ["周辺の人通り", "人流に戻る"]) {
        const button = controls.getByRole("button", { name });
        await expect(button).toBeVisible();
        await expect(button).toBeInViewport({ ratio: 1 });
      }
    } else {
      await expect(status).toBeVisible();
    }
    await expect.poll(async () => Math.abs((await site.boundingBox()).y - before.y)).toBeGreaterThan(80);
    const venue = map.getByRole("button", { name: /富岩運河環水公園.*環水花火/ });
    await expect(venue).toBeVisible();
    await expect(venue).toHaveText("富岩運河環水公園");
    await expect(venue).toBeInViewport({ ratio: 1 });
    const marker = await venue.boundingBox();
    const frame = await map.boundingBox();
    expect(Math.abs(marker.x + marker.width / 2 - frame.x - frame.width / 2)).toBeLessThan(20);
    expect(Math.abs(marker.y + marker.height - frame.y - frame.height / 2)).toBeLessThan(20);
    await page.screenshot({ path: test.info().outputPath("venue.png") });
    await venue.click();
    await expect(page.getByRole("region", { name: "イベント概要" })).toContainText("環水花火");
    await page.getByRole("button", { name: "概要を閉じる" }).click();
    await page.getByRole("button", { name: "人流に戻る" }).click();
    await expect(date).toHaveValue("2026-06-13");
    await expect(venue).toHaveCount(0);
  });
}
