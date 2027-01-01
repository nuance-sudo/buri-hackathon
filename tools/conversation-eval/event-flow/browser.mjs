import { build } from "esbuild";
import { chromium } from "../../loop/node_modules/playwright/index.mjs";

const bundle = await build({
  entryPoints: ["tools/conversation-eval/event-flow/panel.jsx"],
  bundle: true, write: false, jsx: "automatic",
  nodePaths: ["apps/web/node_modules"], define: { "import.meta.env": JSON.stringify({
    VITE_CONVERSATION_ORIGIN: "https://offline.execute-api.ap-northeast-1.amazonaws.com",
    VITE_PUBLIC_SITE: "true", VITE_CONVERSATION_TRACE: "true",
  }) },
  // AssistPanel renders its styles as text. Load side-effect styles on the page below.
  loader: { ".css": "text" }, logOverride: { "ignored-bare-import": "silent" },
});

export const launch = () => chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });

export async function openPanel(browser, width, dialogue = false) {
  const page = await browser.newPage({
    offline: true, viewport: { width, height: 840 }, timezoneId: "Asia/Tokyo",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", error => { errors.push(error.message); console.error(error.message); });
  for (const sheet of ["conversation", "header-date", "../pulse/playback"]) {
    await page.addStyleTag({ path: "apps/web/src/conversation/" + sheet + ".css" });
  }
  await page.evaluate(value => { window.dialogue = value; }, dialogue);
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  return { page, errors };
}
