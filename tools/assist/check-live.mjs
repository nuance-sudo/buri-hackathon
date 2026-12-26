import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { launch, observe, open } from "../conversation-scenarios/browser.mjs";
import { cameraNames } from "../../dist/conversation/assist.js";

mkdirSync(".artifacts/assist",{recursive:true});
const browser = await launch();
try {
  for (const width of [1280,390]) {
    const context = await browser.newContext({viewport:{width,height:840},serviceWorkers:"block"});
    const events = [];
    const page = await open(context, {
      siteNames: Object.fromEntries(cameraNames.map((s,i)=>[String(i+1).padStart(2,"0"),s])),
      adjustCount: r => ({...r,age30Count:2+(Number(r.locationId)*Number(r.observedDateJst.slice(-2)))%13,passingCount:100+Number(r.locationId)+r.hourJst+Number(r.observedDateJst.slice(-2))}),
    },events);
    page.setDefaultTimeout(7000);
    const button = name => page.getByRole("button",{name,exact:true});
    const input = page.getByLabel("人通りを調べる");
    const map = async () => (await observe(page)).map;
    const settled = () => page.waitForFunction(() => document.querySelector('.as-panel[data-stage="result"] .as-input input')?.value === "");
    const step = async q => {
      await input.fill(q);
      await settled();
      assert(await input.evaluate(el=>el===document.activeElement),"focus lost after "+q);
    };
    const shot = name => page.screenshot({path:".artifacts/assist/"+width+"-"+name+".png"});
    try {
      await button("入力サポート").click();
      await step("マルート前");
      await step("地下道");
      const pair = (await map()).pins.map(([id])=>id).sort();
      assert.deepEqual(pair,["08","09"]);
      await step("6/12");
      assert.equal((await map()).date,"2026-06-12");
      const time = page.getByLabel("結果の時間帯");
      assert.match(await time.innerText(),/5〜23時台 合計/);
      await step("6/12の13時");
      assert.equal((await map()).hour,"13");
      assert.match(await time.innerText(),/^13時台/);
      await step("20代");
      await button("30代").click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="結果の属性"]').value==="3");
      await step("前日は？");
      assert.equal((await map()).date,"2026-06-11");
      assert.equal(await page.getByLabel("結果の属性").inputValue(),"3");
      assert.match(await page.getByLabel("結果の時間帯").innerText(),/5〜23時台 合計/);
      await step("6/10〜6/13");
      const rows = page.locator(".as-daily button");
      assert.equal(await rows.count(),4);
      assert.equal(await page.locator(".as-month [aria-pressed=true]").count(),4);
      await shot("calendar");
      await button("2026-06-11").click();
      await page.waitForFunction(()=>document.querySelectorAll(".as-daily button").length===3);
      await button("選択欄を閉じる").click();
      await rows.last().click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="表示日"]').value==="2026-06-13");
      await step("全年代");
      assert.equal(await rows.count(),3);
      assert.equal(await page.getByLabel("結果の属性").inputValue(),"");
      await shot("days");
      await step("6/10と6/13");
      assert.equal(await rows.count(),2);
      await input.fill("北口");
      await button("B を変更 · 地下道南口").click();
      await button("北口・中央").click();
      await settled();
      assert.deepEqual((await map()).pins.map(([id])=>id).sort(),["04","09"]);
      const last = await map();
      await input.dispatchEvent("compositionstart");
      await input.fill("6/12");
      await page.waitForTimeout(660);
      assert.deepEqual(await map(),last);
      await input.dispatchEvent("compositionend");
      await settled();
      assert.equal((await map()).date,"2026-06-12");
      await input.fill("6/10〜6/20");
      await page.waitForTimeout(660);
      assert.equal((await map()).date,"2026-06-12");
      assert.equal(await input.inputValue(),"6/10〜6/20");
      await input.press("Escape");
      assert.equal(await rows.count(),0);
      await button("クリア").click();
      await input.fill("6/10");
      await page.waitForFunction(()=>document.querySelector(".as-input input")?.placeholder==="6/10");
      await input.fill("〜6/12");
      await page.waitForFunction(()=>document.querySelector(".as-input input")?.placeholder==="6/10〜6/12");
      assert.equal((await map()).date,"2026-06-13");
      await step("マルート前");
      assert.equal(await rows.count(),3);
      assert.match(await time.innerText(),/5〜23時台 合計/);
      await step("地下道");
      await page.locator(".as-meter button").nth(1).click();
      await step("マリエ");
      assert.deepEqual((await map()).pins.map(([id])=>id).sort(),["09","11"]);
      await step("30代");
      assert.equal(await page.getByLabel("結果の属性").inputValue(),"3");
      await step("20代");
      assert.equal(await page.getByLabel("結果の属性").inputValue(),"2");
      await input.fill("6/12");
      await input.fill("6/13");
      await settled();
      assert.equal((await map()).date,"2026-06-13");
      assert.deepEqual(events.filter(e=>e.error||e.input),[]);
      console.log(width,"live pass");
    } catch(e) {
      console.log((await page.locator(".as-panel").innerText()).slice(0,600),events.filter(e=>e.error));
      await shot("live-failure");
      throw e;
    } finally {await context.close();}
  }
} finally {await browser.close();}
