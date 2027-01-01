// Synthetic schedule and delayed AI. The browser is offline throughout.
import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { openPanel, launch } from "./browser.mjs";

const browser = await launch();
try {
  mkdirSync(".artifacts/event-flow", { recursive: true });
  for (const width of [1280, 390]) {
    const { page, errors } = await openPanel(browser, width, true);
    await page.evaluate(() => {
      window.mockLog = true;
      window.fetch = async url => {
        if (!url.endsWith("/test-log")) throw Error("Unexpected request");
        return Response.json({reason: "user_daily_limit"}, {status: 409});
      };
      window.calls = [];
      window.testLayout = (body, signal) => new Promise(resolve => {
        window.calls.push(body.text);
        window.late = () => resolve({});
        signal.addEventListener("abort", () => { window.cancelled = true; });
      });
      window.start();
    });
    const input = page.getByLabel("人通りを調べる");
    const calls = () => page.evaluate(() => window.calls);
    const maps = () => page.evaluate(() => window.trace.maps);
    for (const phrase of ["12月29日に", "12月29日にグランドプラザで"]) {
      await input.dispatchEvent("compositionstart");
      await input.fill(phrase);
      await input.dispatchEvent("compositionend");
      await page.waitForTimeout(950);
      assert.deepEqual(await maps(), []);
      assert.deepEqual(await calls(), []);
    }
    await input.fill("富山駅北口の人通り");
    await page.waitForTimeout(950);
    assert.deepEqual(await calls(), []);
    assert.deepEqual(await maps(), []);
    const heading = page.locator(".as-panel header h2");
    const badge = page.getByText("要選択", {exact:true});
    assert.equal(await heading.innerText(), "地点を選択");
    await badge.waitFor();
    const frame = () => page.locator(".as-pair .as-needed").evaluate(el => getComputedStyle(el).border);
    const blue = await frame();
    assert.match(blue, /dashed rgb\(23, 90, 218\)/);
    await input.fill("マルート前と北口");
    await page.locator(".as-needed [aria-label=地点B]").waitFor();
    assert.equal(await frame(), blue);
    await input.fill("スケートのイベント");
    await page.getByRole("region", {name:"検索候補"}).getByText("エコリンク").waitFor();
    assert.equal(await heading.innerText(), "候補を選択");
    await badge.waitFor();
    await page.locator(".as-builder.as-muted").waitFor();
    await input.press("ArrowDown");
    assert.ok(await page.locator('[aria-label="検索候補"] button:focus').count());
    await input.fill("銀河の旅");
    await page.waitForTimeout(500);
    assert.deepEqual(await calls(), []);
    await page.waitForFunction(() => window.calls.length === 1);
    assert.deepEqual(await calls(), ["銀河の旅"]);
    await input.fill("12月29日 16時 スケート");
    await page.waitForFunction(() => window.cancelled);
    await page.evaluate(() => window.late());
    await page.waitForTimeout(950);
    assert.deepEqual(await calls(), ["銀河の旅"]);
    assert.deepEqual(await maps(), []);
    const chip = page.getByRole("button", { name: /エコリンク/ }).first();
    await chip.waitFor();
    await page.screenshot({ path: `.artifacts/event-flow/search-${width}.png` });
    await chip.click();
    await badge.waitFor({state:"hidden"});
    await input.fill("それは何時から？");
    const result = page.locator(".as-events");
    await result.getByText(/開始時刻は未確認/).waitFor();
    assert.match(await result.innerText(), /2026-12-20.*2027-01-10/);
    await input.fill("その会場の近くの人通りは？");
    await page.waitForFunction(() => window.trace.maps.length > 0);
    const [selected] = await maps();
    assert.deepEqual(selected.places, ["17"]);
    assert.equal(selected.hour, 16);
    await page.getByLabel("テスト記録", {exact: true}).getByText(/上限/).first().waitFor();
    await input.fill("マルート前の人通り");
    await page.waitForFunction(() => window.trace.maps.at(-1)?.places?.[0] === "09");
    assert.deepEqual(errors, []);
    console.log(width, "search OK");
    await page.close();
  }
} finally { await browser.close(); }
