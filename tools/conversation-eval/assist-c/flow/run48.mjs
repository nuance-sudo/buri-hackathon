import assert from "node:assert/strict";
import { build } from "esbuild";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { chromium } from "../../../loop/node_modules/playwright/index.mjs";
import { cameraNames } from "../../../../dist/conversation/assist.js";

const cases = readFileSync(new URL("cases.tsv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map(line => line.split("\t").slice(0, 4));
const widths = process.argv.length > 2 ? process.argv.slice(2).map(Number) : [1280, 390];
if (widths.some(width => ![1280, 390].includes(width))) throw new Error("Use 1280 or 390");
const output = ".artifacts/event-flow";
mkdirSync(output, { recursive: true });

// Keep the application's parser and UI intact. Only adapt the existing browser
// harness to the event fixture, date trace and the local schedule provider.
const fixturePlugin = {
  name: "event-flow-fixture",
  setup(builder) {
    builder.onLoad({ filter: /assist-b\/panel\.jsx$/ }, ({ path }) => {
      let contents = readFileSync(path, "utf8");
      function replace(from, to) {
        if (!contents.includes(from)) throw new Error("Panel harness changed: " + from);
        contents = contents.replace(from, to);
      }
      replace("const december = fixture();", "setup(data, testMap);\nconst december = fixture();");
      replace('days:dates.map(d=>d.startsWith("2026-06-")?Number(d.slice(-2)):d),',
        "days:dates.map(short), event:p.assistEvent,");
      replace('return mode==="C" ? <MapDates.Provider', 'return mode==="local" ? <MapDates.Provider');
      return {
        loader: "jsx",
        contents: 'import { setup, short } from "../assist-c/flow/fixture.mjs";\n' + contents,
      };
    });
  },
};
const bundle = await build({
  entryPoints: ["tools/conversation-eval/assist-b/panel.jsx"],
  plugins: [fixturePlugin], bundle: true, write: false, jsx: "automatic",
  nodePaths: ["apps/web/node_modules"], define: { "import.meta.env": "{}" },
  loader: { ".css": "text" }, logLevel: "silent",
});

async function replay(browser, width) {
  const page = await browser.newPage({
    offline: true, viewport: { width, height: 840 }, timezoneId: "Asia/Tokyo",
  });
  page.setDefaultTimeout(15000);
  const errors = [];
  const results = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.addStyleTag({ path: "apps/web/src/conversation/conversation.css" });
    await page.addStyleTag({ path: "apps/web/src/conversation/header-date.css" });
    await page.addScriptTag({ content: bundle.outputFiles[0].text });
    let previousId, site;
    for (const [id, , action, input] of cases) {
      if (id !== previousId) {
        previousId = id;
        site = null;
        await page.evaluate(missing => {
          window.configure(missing);
          window.start("N", [], 0, null, "local");
        }, id === "S08");
      }
      const before = await page.evaluate(() => window.trace.maps);
      if (action === "クリック") {
        const button = page.locator(".as-events article").filter({ hasText: "ガウディ展" })
          .getByRole("button", { name: /の人通り/ }).first();
        const name = (await button.innerText()).replace(/の人通り$/, "");
        site = String(cameraNames.indexOf(name) + 1).padStart(2, "0");
        await button.click();
      } else {
        await page.getByLabel("人通りを調べる").fill(input);
      }
      // Allow the panel's automatic application timer to fire, including turns
      // which should only show a message and never update the map.
      await page.waitForFunction(() => document.querySelector(
        ".as-event-answer, .as-events article, .as-warn, [role=alert]"));
      // Keep a quiet window longer than auto-apply, also on non-mutating turns.
      await page.waitForTimeout(800);
      const answer = await page.locator(".as-event-answer:visible, .as-daily:visible, .as-events article:visible").allInnerTexts();
      const maps = await page.evaluate(() => window.trace.maps);
      if ((id === "M10" && maps.length === 3) || (id === "M01" && !maps.length)) {
        await page.locator(".as-panel").screenshot({ path: output + "/" + id + "-" + width + ".png" });
      }
      results.push({
        id, input, site, before: before.at(-1) ?? null,
        changes: maps.slice(before.length), state: maps.at(-1) ?? null,
        errors: errors.splice(0), answer: answer.join("\n"), screen: await page.locator(".as-panel").innerText(),
      });
    }
    // Additional checks do not count towards the fixed 48 operations.
    const start = () => page.evaluate(() => {
      window.configure(false);
      window.start("N", [], 0, null, "local");
    });
    const ask = page.getByLabel("人通りを調べる");
    const maps = () => page.evaluate(() => window.trace.maps);
    await start();
    await ask.fill(cases[0][3]);
    await page.getByRole("button", { name: "2026-06-01", exact: true }).click();
    await page.waitForFunction(() => window.trace.maps.length > 0);
    assert.deepEqual((await maps())[0].days, ["0601"]);
    assert.deepEqual((await maps())[0].places, ["17"]);
    await ask.fill("マルート前と");
    await page.waitForTimeout(850);
    assert.equal((await maps()).length, 1);
    await start();
    await ask.fill("グランドプラザの夕方のイベント");
    const card = page.locator(".as-events article").filter({ hasText: "ガウディ展" });
    await card.getByRole("button", { name: /の人通り/ }).first().click();
    const selected = (await maps())[0];
    assert.match(selected.event, /ガウディ展/);
    assert.equal(selected.time, "16-18");
    assert.deepEqual(errors, []);
  } finally {
    writeFileSync(output + "/" + width + ".json", JSON.stringify(results, null, 2));
    await page.close();
  }
  const scores = execFileSync(process.execPath, [
    fileURLToPath(new URL("score.mjs", import.meta.url)), output + "/" + width + ".json",
  ], { encoding: "utf8" });
  writeFileSync(output + "/" + width + "-scores.json", scores);
  const { summary, results: scored } = JSON.parse(scores);
  console.log(width, summary);
  if (scored.some(row => !row.pass)) process.exitCode = 1;
}

const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
try {
  for (const width of widths) await replay(browser, width);
} finally {
  await browser.close();
}
