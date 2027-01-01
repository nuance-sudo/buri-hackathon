// Run after a voice-enabled fixture build. No live mic, AWS or external map tiles.
import assert from "node:assert/strict";
import { chromium, expect } from "@playwright/test";
import { startLocalServer } from "../../dist/api/local-server.js";
import { loadConversation } from "./conversation-fixture.mjs";

import { mode, v2 } from "../../apps/web/scripts/voice-mode.mjs";

const name = v2 ? "chibi-asr-v2" : "chibi-asr";
const moduleName = v2 ? "asr-v2.mjs" : "asr.mjs";
let failLoad = false;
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
      const tone = ctx.createOscillator(), gain = ctx.createGain();
      tone.connect(gain).connect(output);
      tone.start();
      // Speech is the tone; silence ends an utterance while the same microphone stays open.
      window.setTone = on => { gain.gain.value = on ? 1 : 0; };
      window.track = output.stream.getAudioTracks()[0];
      return output.stream;
    };
  });
  await loadConversation(page, origin, { fullDay:true, passthrough(route) {
    const path = new URL(route.request().url()).pathname;
    if (route.request().url().endsWith("?real") || !path.endsWith(`/${name}/js/${moduleName}`)) return route.continue();
    if (failLoad) return route.abort();
    // Run the real WASM initialization, replacing only the model and decoder.
    return route.fulfill({contentType:"text/javascript",body: `
      import { runtime } from "./${moduleName}?real";
      let loaded = false, listening = false, sessions = 0;
      // Each utterance gets a fresh listener: parent turn, update, and an empty tail.
      const texts = ["親水広場", "13時", "", "14時"];
      export async function load(name, { url }) {
        if (loaded || name !== "${name}" || url.href !== new URL("/assets/${name}/model.gguf", location.href).href) throw Error();
        await runtime();
        loaded = true;
        return { stream({words, fillers}) {
          if (words.length !== ${mode === "v2" ? 0 : 27} || fillers !== ${mode !== "v2-clean"}) throw Error();
          if (listening) throw Error();
          listening = true;
          const text = texts[sessions++] ?? "";
          let heard = false;
          return {
            accept(samples) {
              if (!(samples instanceof Float32Array) || samples.length > 1600) throw Error();
              if (heard || !samples.some(x => Math.abs(x) > 0.003)) return [];
              heard = true;
              return ["総曲輪", fillers ? "ひろば" : "え、ひろば"];
            },
            finish() { return heard && text ? (fillers ? text : "え、" + text) : ""; },
            free() { listening = false; },
          };
        }, listen() {
          if (listening) throw Error();
          listening = true;
          const text = texts[sessions++] ?? "";
          let heard = false;
          return {
            push(samples) {
              if (!(samples instanceof Int16Array) || samples.length > 1600) throw Error();
              if (samples.some(x => Math.abs(x) > 100)) heard = true;
              return JSON.stringify({utterances:[], partial: heard ? "ひろば" : ""});
            },
            finish() { return JSON.stringify({utterances: heard && text ? [{text}] : [], partial:""}); },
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
  assert(!requests.some(r => r.url().includes("chibi-asr")));
  await start.click();
  // Utterance 1: speech, then about one second of silence applies it. The mic stays open.
  await expect(input).toHaveValue("ひろば");
  await page.evaluate(() => window.setTone(false));
  await expect(panel).toHaveAttribute("data-stage","result",{timeout:15000});
  await expect(panel).toContainText("親水広場");
  await expect(panel).toContainText("聞き取り中 · 話すたびに反映");
  await expect(page.getByLabel("音声入力を終了")).toBeVisible();
  assert.equal(await page.evaluate(() => window.track.readyState),"live");
  // Utterance 2 on the same microphone changes the time of the same place.
  await page.evaluate(() => window.setTone(true));
  await page.waitForTimeout(500);
  await page.evaluate(() => window.setTone(false));
  await expect(input).toHaveValue("13時",{timeout:15000});
  await expect(panel).toHaveAttribute("data-stage","result",{timeout:15000});
  await expect(panel).toContainText("13時台");
  await expect(panel).toContainText("親水広場");
  assert.equal(await page.evaluate(() => window.track.readyState),"live");
  // Finish with an empty tail: ends once and does not resend an applied turn.
  await page.getByLabel("音声入力を終了").click();
  await expect(start).toBeVisible();
  await expect(panel).toContainText("13時台");
  assert.equal(await page.evaluate(() => window.track.readyState),"ended");
  // Reuse the model and flush speech without waiting for silence.
  await start.click();
  await expect(input).toHaveValue("ひろば");
  await page.getByLabel("音声入力を終了").click();
  await expect(start).toBeVisible();
  await expect(input).toHaveValue("14時");
  await expect(panel).toHaveAttribute("data-stage","result",{timeout:15000});
  await expect(panel).toContainText("14時台");
  // Cancel drops the unconfirmed phrase and keeps the applied result.
  await start.click();
  await page.evaluate(() => window.setTone(true));
  await expect(input).toHaveValue("ひろば");
  await page.getByRole("button",{name:"取り消す",exact:true}).click();
  await expect(input).toHaveValue("");
  await expect(panel).toHaveAttribute("data-stage","result");
  await expect(panel).toContainText("親水広場");
  assert.equal(await page.evaluate(() => window.track.readyState),"ended");
  await page.evaluate(() => { window.deny = true; });
  await start.click();
  await expect(panel).toContainText("マイクの使用を許可");
  await expect(input).toBeEditable();
  failLoad = true;
  await start.click();
  await expect(panel).toContainText("音声認識を開始できませんでした");
  await expect(panel).toContainText("14時台");
  await expect(input).toBeEditable();
  assert(!requests.some(r=>r.method()==="POST"));
  assert(requests.filter(r => r.url().includes("chibi-asr")).every(r => new URL(r.url()).origin === origin));
} finally {
  await browser.close();
  server.close();
}
