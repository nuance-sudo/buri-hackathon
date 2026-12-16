import { createRequire } from "node:module";
import { resolve } from "node:path";

export async function openPulse(url, { width = 1440, height = 950 } = {}) {
  if (typeof url !== "string" || !/^http:\/\/127\.0\.0\.1:[0-9]+(?:[/?#]|$)/.test(url)) {
    throw new Error("A loopback URL with an explicit port is required.");
  }
  const target = new URL(url);
  const { chromium } = createRequire(resolve("tools/loop/package.json"))("@playwright/test");
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
    args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
  });

  try {
    const context = await browser.newContext({
      viewport: { width, height },
      locale: "ja-JP",
      timezoneId: "Asia/Tokyo",
      serviceWorkers: "block",
      reducedMotion: "reduce",
    });
    await context.route("**/*", async (route) => {
      if (new URL(route.request().url()).origin !== target.origin) return route.abort();

      // Playwright only routes the first URL of a browser redirect chain.
      const response = await route.fetch({ maxRedirects: 0, timeout: 90_000 }).catch(() => null);
      if (!response) return route.abort();
      try {
        if ([301, 302, 303, 307, 308].includes(response.status())) return await route.abort();
        await route.fulfill({ response });
      } finally {
        await response.dispose();
      }
    });
    await context.routeWebSocket("**/*", (socket) => socket.close());

    const page = await context.newPage();
    page.setDefaultTimeout(90_000);
    await page.goto(target.href);
    await page.locator('[data-map-ready="true"]').waitFor({ state: "visible" });
    return { page, browser };
  } catch (error) {
    await browser.close().catch(() => {});
    throw error;
  }
}
