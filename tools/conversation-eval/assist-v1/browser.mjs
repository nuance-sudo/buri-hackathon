import { build } from "esbuild";
import { chromium } from "../../loop/node_modules/playwright/index.mjs";

export async function panel(run) {
  const { outputFiles } = await build({
    entryPoints: ["tools/conversation-eval/assist-v1/panel.jsx"],
    bundle: true,
    write: false,
    jsx: "automatic",
    nodePaths: ["apps/web/node_modules"],
    define: { "import.meta.env": "{}" },
    minify: true,
    loader: { ".css": "text" },
  });
  const browser = await chromium.launch({
    executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  });
  try {
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
      offline: true,
    });
    page.on("pageerror", (e) => console.error(e.message));
    await page.addScriptTag({ content: outputFiles[0].text });
    await run(
      (item, hint) =>
        page.evaluate((args) => window.probe(...args), [item, hint]),
      browser.version(),
    );
  } finally {
    await browser.close();
  }
}
