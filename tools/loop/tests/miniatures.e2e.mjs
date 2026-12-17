import { build } from "esbuild";
import { fileURLToPath } from "node:url";
import { expect, test } from "@playwright/test";

test.use({ deviceScaleFactor: 1 });

test("city miniatures follow camera pitch, night lighting and walking phase", async ({ page }, info) => {
  const bundle = await build({
    entryPoints: [fileURLToPath(new URL("../../../apps/web/src/pulse/drawMotion.ts", import.meta.url))],
    write: false, bundle: true, globalName: "motion",
  });
  await page.addScriptTag({ content: bundle.outputFiles[0].text });
  await page.setContent('<style>body{margin:0;width:440px;background:#152f3e}canvas{display:block;width:440px;height:148px}</style>');
  const changes = await page.evaluate(() => {
    function render(pitch, hour, elapsed = 0, zoom = 18) {
      const canvas = document.body.appendChild(document.createElement("canvas"));
      const ctx = canvas.getContext("2d");
      const map = {
        getCanvas: () => canvas, getPitch: () => pitch, getZoom: () => zoom,
        project: ([x, y]) => ({ x, y }),
      };
      const people = [], runs = [];
      for (const [i, angle] of [0.35, -0.48, 2.7, Math.PI / 2].entries()) {
        const x = 55 + i * 110;
        // Keep the anchor fixed across frames so position changes cannot mask a frozen gait.
        const path = y => ({
          points: [-1, 1].map(k => [x + k * 40 * Math.cos(angle), y + k * 40 * Math.sin(angle)]),
          distances: [0, 16], length: 16,
        });
        runs.push({ id: "car" + (i + 1), times: [0, 60], distances: [0, 16], path: path(55) });
        people.push({ path: path(140), offset: 8 - elapsed / 1000 * 1.3, speed: 1.3, color: "#ff9844" });
      }
      motion.draw(ctx, map, people, runs, hour, elapsed, 30);
      return {
        trams: ctx.getImageData(0, 0, 440, 104).data,
        walkers: ctx.getImageData(0, 104, 440, 44).data,
      };
    }
    const day = render(48, 12);
    const night = render(48, 21);
    const overhead = render(0, 12);
    const step = render(48, 12, 170);
    const dots = render(48, 12, 0, 14);
    const differs = (a, b) => a.some((value, i) => value !== b[i]);
    return {
      lighting: differs(day.trams, night.trams),
      pitch: differs(day.trams, overhead.trams),
      stationaryTrams: !differs(day.trams, step.trams),
      walking: differs(day.walkers, step.walkers),
      simplified: differs(day.walkers, dots.walkers),
    };
  });
  await info.attach("city-models", { body: await page.locator("body").screenshot(), contentType: "image/png" });
  expect(changes).toEqual({ lighting: true, pitch: true, stationaryTrams: true, walking: true, simplified: true });
});
