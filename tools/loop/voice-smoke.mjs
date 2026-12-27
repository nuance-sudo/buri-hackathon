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
      window.track = output.stream.getAudioTracks()[0];
      return output.stream;
    };
  });
  // Replace only the SDK. Exercise the real capture worklet, Worker and preview UI.
  await loadConversation(page, origin, { fullDay:true, passthrough(route) {
    const path = new URL(route.request().url()).pathname;
    if (!path.includes("/moonshine-")) return route.continue();
    if (!path.endsWith("/index.js")) return route.fulfill({body:"fixture"});
    return route.fulfill({contentType:"text/javascript",body:`
      export const ModelArch = { TinyStreaming: 2 };
      export const Transcriber = { load({options}) {
        if (options.keyterm_boost !== "2.0") throw Error();
        let terms = [];
        return { setKeyterms(t) { terms = t; }, createStream() {
          let stopped = false;
          return {
            start() { if (terms.length) throw Error(); },
            addAudio() { if (terms.length) throw Error(); },
            stop() { if (terms.length !== 27) throw Error(); stopped = true; },
            transcribe() { return {lines:[{text:stopped ? "浸水広場" : "マルート前"}]}; },
            close() {},
          };
        }};
      }};
    `});
  }});
  await page.goto(origin+"/?assist=1&copilot=chat&basemap=offline-grid&motion=reduce");
  const start = page.getByLabel("音声入力を開始");
  const input = page.getByLabel("人通りを調べる", {exact:true});
  const panel = page.locator(".as-panel");
  await expect(start).toBeVisible();
  assert(!requests.some(r => r.url().includes("moonshine-")));
  await start.click();
  await expect(input).toHaveValue("マルート前");
  await page.waitForTimeout(750);
  await expect(panel).toHaveAttribute("data-stage","draft");
  await page.getByLabel("音声入力を終了").click();
  await expect(panel).toHaveAttribute("data-stage","result");
  await expect(panel).toContainText("親水広場");
  assert.equal(await page.evaluate(() => window.track.readyState),"ended");
  await input.fill("昨日の");
  await start.click();
  await expect(input).toHaveValue("昨日のマルート前");
  await page.getByRole("button",{name:"取り消す",exact:true}).click();
  await expect(input).toHaveValue("昨日の");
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
