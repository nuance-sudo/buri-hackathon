import { defineConfig } from "@playwright/test";

const baseURL = process.env.LOOP_BASE_URL;
if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(baseURL ?? "")) {
  throw new Error("Run Playwright via make verify (loopback base URL required).");
}
export default defineConfig({
  testDir: "./tests",
  testMatch: "*.e2e.mjs",
  workers: 1,
  retries: 0,
  timeout: 45_000,
  reporter: [["list"], ["json", { outputFile: process.env.LOOP_BROWSER_REPORT }]],
  outputDir: process.env.LOOP_BROWSER_RESULTS,
  use: {
    baseURL,
    browserName: "chromium",
    viewport: { width: 960, height: 540 },
    timezoneId: "Asia/Tokyo",
    locale: "ja-JP",
    screenshot: "only-on-failure",
    trace: "retain-on-failure",
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
    },
  },
});
