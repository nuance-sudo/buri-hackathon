import { expect, test } from "@playwright/test";
import { loadConversation } from "../conversation-fixture.mjs";

const origin = process.env.LOOP_ANALYTICS_URL;
if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin ?? "")) throw new Error("Use make verify");

test("月日は今年を優先し、前年の実測は確認後だけ表示する @smoke", async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 840 });
  await page.clock.setFixedTime(new Date("2026-01-01T00:30:00+09:00"));
  await loadConversation(page, origin, { fullDay: true, extraDates: ["2025-01-09", "2026-01-01", "2025-01-01"], siteNames: { "01": "マルート前" } });
  await page.getByRole("button", { name: "まちの動き", exact: true }).click();
  await page.getByRole("button", { name: "入力サポート", exact: true }).click();
  const ask = page.getByLabel("人通りを調べる");
  const date = page.getByLabel("表示日", { exact: true });
  await ask.fill("2026/6/10 マルート前");
  await expect(date).toHaveValue("2026-06-10");
  await ask.fill("1/9");
  const question = page.getByText("2025年1月9日の実測を表示しますか？", { exact: true });
  await expect(question).toBeVisible();
  await ask.press("Enter");
  await page.screenshot({ animations: "disabled", path: test.info().outputPath("previous-year.png") });
  await expect(date).toHaveValue("2026-06-10");
  await page.getByRole("button", { name: "キャンセル", exact: true }).click();
  await expect(question).toBeHidden();
  await expect(date).toHaveValue("2026-06-10");
  await ask.fill("1/9");
  await page.getByRole("button", { name: "表示する", exact: true }).click();
  await expect(date).toHaveValue("2025-01-09");
  await ask.fill("1/1");
  await expect(date).toHaveValue("2026-01-01");
});

test("会話でも年を省いた日付を確認し、承認した実測日を使う", async ({ page }) => {
  await page.clock.setFixedTime(new Date("2027-01-01T00:30:00+09:00"));
  await loadConversation(page, origin, { fullDay: true, extraDates: ["2026-01-09"] });
  await page.getByRole("button", { name: "まちの動き", exact: true }).click();
  const field = page.getByRole("textbox", { name: "メッセージ" });
  await field.fill("1月9日の中央通り 13時");
  await field.press("Enter");
  const answer = page.locator(".msg-turn").last();
  await expect(answer).toContainText("2026年1月9日の実測を表示しますか？");
  const date = page.getByLabel("表示日", { exact: true });
  await expect(date).toHaveValue("2026-06-13");
  await answer.getByRole("button", { name: "表示する", exact: true }).click();
  await expect(date).toHaveValue("2026-01-09");
});
