// Run after a voice-enabled fixture build. No live mic, AWS or external map tiles.
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { startLocalServer } from "../../dist/api/local-server.js";
import { loadConversation } from "./conversation-fixture.mjs";

const browser = await chromium.launch({
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const { server, origin } = await startLocalServer({}, {webRoot: "apps/web/dist"});
try {
  const page = await browser.newPage({viewport: {width: 390, height: 844}});
  const requests = [];
  page.on("request", r => requests.push(r));
  await page.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = async () => {
      if (window.deny) throw new DOMException("blocked", "NotAllowedError");
      const ctx = new AudioContext(), output = ctx.createMediaStreamDestination();
      const tone = ctx.createOscillator();
      tone.connect(output);
      tone.start();
      window.stopTone = () => tone.stop();
      window.track = output.stream.getAudioTracks()[0];
      return output.stream;
    };
  });
  await loadConversation(page, origin, { fullDay:true, passthrough(route) {
    const path = new URL(route.request().url()).pathname;
    if (route.request().url().endsWith("?real") || !path.endsWith("/chibi-asr/js/asr.mjs")) return route.continue();
    // Run the real WASM initialization, replacing only the model and decoder.
    return route.fulfill({contentType:"text/javascript",body: `
      import { runtime } from "./asr.mjs?real";
      let loaded = false, listening = false;
      export async function load(name, { url }) {
        if (loaded || name !== "chibi-asr" || url.href !== new URL("/assets/chibi-asr/model.gguf", location.href).href) throw Error();
        await runtime();
        loaded = true;
        return { listen() {
          if (listening) throw Error();
          listening = true;
          let first = true;
          return {
            push(samples) {
              if (!(samples instanceof Int16Array) || samples.length > 1600) throw Error();
              if (first && !samples.some(x => Math.abs(x) > 100)) return JSON.stringify({utterances:[],partial:""});
              const utterances = first ? [{text:"浸水"}] : [];
              first = false;
              return JSON.stringify({utterances, partial:"ひろば"});
            },
            finish() { return JSON.stringify({utterances:[{text:"広場"}], partial:""}); },
            free() { listening = false; },
          };
        }};
      }
    `});
  }});
  await page.goto(origin+"/?assist=1&copilot=chat&basemap=offline-grid&motion=reduce");
  const start = page.getByLabel("音声入力を開始");
  const input = page.getByLabel("人通りを調べる", {exact:true});
  const panel = page.locator(".as-panel");
  await expect(start).toBeVisible();
  assert(!requests.some(r => r.url().includes("chibi-asr/")));
  await start.click();
  await expect(input).toHaveValue("浸水ひろば");
  await page.waitForTimeout(750);
  await expect(panel).toHaveAttribute("data-stage","draft");
  await page.getByLabel("音声入力を終了").click();
  await expect(panel).toHaveAttribute("data-stage","result");
  await expect(panel).toContainText("親水広場");
  assert.equal(await page.evaluate(() => window.track.readyState),"ended");
  await input.fill("昨日の");
  await start.click();
  await expect(input).toHaveValue("昨日の浸水ひろば");
  await page.getByRole("button",{name:"取り消す",exact:true}).click();
  await expect(input).toHaveValue("昨日の");
  assert.equal(await page.evaluate(() => window.track.readyState),"ended");
  await input.fill("");
  await start.click();
  await expect(input).toHaveValue("浸水ひろば");
  await page.evaluate(() => window.stopTone());
  await expect(panel).toHaveAttribute("data-stage","result");
  await expect(panel).toContainText("親水広場");
  assert.equal(await page.evaluate(() => window.track.readyState),"ended");
  await page.evaluate(() => { window.deny = true; });
  await start.click();
  await expect(panel).toContainText("マイクの使用を許可");
  await expect(input).toBeEditable();
  assert(!requests.some(r=>r.method()==="POST"));
} finally {
  await browser.close();
  server.close();
}
