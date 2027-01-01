// Local-only replay. Each mode gets a clean browser context with the same recordings.
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { chromium } from "@playwright/test";
import { createServer } from "vite";
import { startLocalServer } from "../../dist/api/local-server.js";
import { cameraNames } from "../../dist/conversation/assist.js";

const manifest = process.argv[2];
const runtimeOnly = manifest === "--runtime-only";
if (!manifest) throw Error("Specify a JSON manifest or --runtime-only");
const cases = runtimeOnly ? [] : JSON.parse(await readFile(manifest, "utf8"));
if (!runtimeOnly && !cases.length) throw Error("No recordings");
for (const item of cases) {
  if (typeof item.reference !== "string") throw Error("Missing reference");
  item.audio = await readFile(resolve(dirname(manifest), item.file), "base64");
}
const modes = ["v1", "v2", "v2-words", "v2-clean"];
const selected = process.argv[3];
if (selected && !modes.includes(selected)) throw Error("Unknown voice mode");
const vite = await createServer({ configFile: false, logLevel: "error", server: { middlewareMode: true, hmr: false, ws: false } });
const { score } = await vite.ssrLoadModule("/tools/loop/voice-score.ts").finally(() => vite.close());
const browser = await chromium.launch({ executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE });
const { server, origin } = await startLocalServer({}, { webRoot: "apps/web/public" });
try {
  for (const mode of selected ? [selected] : runtimeOnly ? ["v1", "v2"] : modes) {
    const page = await browser.newPage();
    const requests = [];
    page.on("request", r => requests.push(r));
    await page.route("**/*", route => {
      const r = route.request();
      if (r.method() !== "GET" || !r.url().startsWith(origin + "/")) return route.abort();
      if (r.url() === origin + "/") return route.fulfill({ contentType: "text/html", body: "<title>ASR</title>" });
      return route.continue();
    });
    await page.goto(origin);
    const result = await page.evaluate(async ({ mode, words, cases, runtimeOnly }) => {
      const now = () => performance.now();
      const start = now();
      if (runtimeOnly) {
        const path = mode === "v1" ? "/assets/chibi-asr/js/asr.mjs" : "/assets/chibi-asr-v2/js/asr-v2.mjs";
        const { runtime } = await import(path);
        await runtime();
        return { wasmInitMs: now() - start, bytes: performance.getEntriesByType("resource")
          .filter(r => r.name.includes("/assets/")).reduce((n,r) => n + r.decodedBodySize, 0) };
      }
      async function open() {
        const worker = new Worker("/assets/voice-recognizer.js", { type: "module" });
        await new Promise((done, fail) => {
          const timer = setTimeout(() => fail(Error("load timeout")), 90000);
          worker.onerror = () => fail(Error("worker failed"));
          worker.onmessage = ({data}) => {
            clearTimeout(timer);
            if (data.ready) done();
            else fail(Error("Check prepared model and runtime for " + mode));
          };
          worker.postMessage({start:true, mode, words});
        });
        return worker;
      }
      (await open()).terminate();
      const coldMs = now() - start;
      const revisit = now();
      const worker = await open();
      const revisitMs = now() - revisit;
      const rows = [];
      for (const {audio, reference} of cases) {
        const ctx = new OfflineAudioContext(1, 1, 16000);
        const clip = await ctx.decodeAudioData(Uint8Array.from(atob(audio), c => c.charCodeAt(0)).buffer);
        if (clip.numberOfChannels !== 1) throw Error("Use mono audio");
        const pcm = clip.getChannelData(0);
        const begin = now();
        let firstMs = null, stop;
        const turn = new Promise((done, fail) => {
          const timer = setTimeout(() => fail(Error("turn timeout")), clip.duration * 1000 + 15000);
          worker.onerror = () => fail(Error("worker failed"));
          worker.onmessage = ({data}) => {
            if (data.error) fail(Error("decoder failed"));
            if (data.partial) firstMs ??= now() - begin;
            if ("turn" in data) {
              clearTimeout(timer);
              done({ reference, text:data.turn, firstMs, finishMs:now() - stop });
            }
          };
        });
        // Match AudioWorklet delivery at 100 ms intervals, then manually end the clip.
        for (let i = 0; i < pcm.length; i += 1600) {
          const end = Math.min(i + 1600, pcm.length);
          await new Promise(r => setTimeout(r, Math.max(0, begin + end / 16 - now())));
          worker.postMessage(pcm.slice(i, end));
        }
        stop = now();
        worker.postMessage({turn:true});
        rows.push(await turn);
      }
      worker.terminate();
      return { coldMs, revisitMs, rows };
    }, { mode, words: cameraNames, cases, runtimeOnly });
    const { rows, ...timings } = result;
    const output = { mode, chromium: browser.version(), ...timings,
      modelGets: requests.filter(r => r.url().endsWith(".gguf")).length };
    if (rows) {
      output.rows = rows.map(({reference, text, ...ms}) => ({ ...ms, ...score(reference, text) }));
      for (const key of ["raw","corrected"]) {
        const spoken = output.rows.filter(r => r.reference);
        const places = spoken.filter(r => r.expected.places.length);
        const chars = spoken.reduce((n,r) => n + r.reference.length, 0);
        output[key] = {
          cer: chars ? spoken.reduce((n,r) => n + r[key].errors, 0) / chars : null,
          placeRate: places.length ? places.filter(r => r[key].placesMatch).length / places.length : null,
          conditionRate: spoken.length ? spoken.filter(r => r[key].conditionsMatch).length / spoken.length : null,
          extraPlaceCases: output.rows.filter(r => r[key].extraPlaces.length).length,
          falseTurns: output.rows.filter(r => !r.reference && r[key].text).length,
        };
      }
    }
    console.log(JSON.stringify(output));
    await page.close();
  }
} finally {
  await browser.close();
  server.close();
}
