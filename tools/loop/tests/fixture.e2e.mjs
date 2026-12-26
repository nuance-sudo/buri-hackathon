import { expect, test } from "@playwright/test";

test("renders fixed synthetic samples from the local HTTP fixture", { tag: "@smoke" }, async ({ page, baseURL }, testInfo) => {
  const externalRequests = [];
  await page.route("**/*", (route) => {
    if (new URL(route.request().url()).origin === baseURL) return route.continue();
    externalRequests.push(route.request().url());
    return route.abort();
  });
  await page.goto("/");
  await expect(page.getByRole("status")).toContainText("2026-12-01T09:00:00+09:00");
  await expect(page.getByText("検証地点 B: 0")).toBeVisible();
  await expect(page.getByText("検証地点 C: 未計測")).toBeVisible();
  expect(externalRequests).toEqual([]);
  if (process.env.LOOP_PROBE === "1") {
    await expect(page.getByRole("listitem").first(), "intentional harness failure").toHaveText("検証地点 A: 999", { timeout: 500 });
  } else {
    await expect(page.getByRole("listitem").first()).toHaveText("検証地点 A: 42");
    await page.screenshot({ path: testInfo.outputPath("fixture.png") });
  }
});
