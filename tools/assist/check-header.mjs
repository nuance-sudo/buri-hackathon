import assert from "node:assert/strict";
import { launch, open } from "../conversation-scenarios/browser.mjs";

const browser = await launch();
try {
  for (const width of [1280,390]) {
    const context = await browser.newContext({viewport:{width,height:840},serviceWorkers:"block"});
    const events = [];
    const page = await open(context,{extraDates:["2026-05-31","2026-06-01","2026-06-02"]},events);
    page.setDefaultTimeout(8000);
    const button = name=>page.getByRole("button",{name,exact:true});
    const date = page.getByLabel("表示日",{exact:true});
    try {
      // Changing dates must not reframe the map around every event venue.
      const pins = page.locator('.map-point:is([data-location="04"],[data-location="09"])');
      const positions = () => pins.evaluateAll(nodes => nodes.map(node => node.style.transform));
      await page.locator(".event-areas summary").waitFor();
      await pins.first().waitFor({state:"attached"});
      const initial = await positions();
      assert.equal(initial.length,2);
      await button("カレンダー").click();
      await button("2026-06-11").click();
      await button("キャンセル").click();
      assert.equal(await date.inputValue(),"2026-06-13");
      await date.click();
      await button("2026-06-12").click();
      await button("反映").click();
      await page.waitForFunction(()=>document.querySelector('[aria-label="表示日"]').value==="2026-06-12");
      await date.fill("2026-06-02");
      await page.waitForFunction(()=>document.querySelector('[aria-label="表示日"]').value==="2026-06-02");
      await page.locator(".event-areas summary").waitFor();
      assert.deepEqual(await positions(),initial);
      await date.fill("2026-06-12");
      await page.locator(".event-areas summary").waitFor({state:"hidden"});
      await button("カレンダー").click();
      await page.locator(".as-event").filter({hasText:"山王まつり"}).click();
      await button("反映").click();
      await page.getByLabel("地点A").selectOption("17");
      await page.locator(".as-daily").waitFor();
      assert.equal(await date.inputValue(),"2026-05-31");
      await page.getByLabel("人通りを調べる").fill("6/10〜6/12");
      await page.locator(".map-date-host .as-month").waitFor();
      await page.waitForTimeout(1150);
      assert.equal(await page.locator(".as-month").count(),1);
      assert.equal(await page.locator(".as-month [aria-pressed=true]").count(),3);
      const month = page.locator(".map-date-host .as-month");
      const input = page.getByLabel("人通りを調べる");
      await page.mouse.move(2,830);
      if (width===1280) await button("2026-06-11").hover();
      else await button("2026-06-11").focus();
      await page.waitForTimeout(4250);
      assert.equal(await month.count(),1,"hover or focus must keep the preview open");
      await page.mouse.move(2,830);
      await input.focus();
      await page.waitForTimeout(1000);
      assert.equal(await month.count(),1,"restart grace period on departure");
      await month.waitFor({state:"hidden",timeout:5000});
      assert.equal(await date.inputValue(),"2026-06-10");
      await input.fill("6月12日");
      await month.waitFor();
      await month.waitFor({state:"hidden",timeout:7500});
      assert.equal(await date.inputValue(),"2026-06-12");
      await button("カレンダー").click();
      await button("2026-06-10").click();
      await page.mouse.move(2,830);
      await input.focus();
      await page.waitForTimeout(4300);
      assert.equal(await month.count(),1,"manual selection must not expire");
      await page.keyboard.press("Escape");
      assert.equal(await page.locator(".as-month").count(),0);
      assert.equal(await date.inputValue(),"2026-06-12");
      const url = new URL(page.url());
      url.searchParams.delete("motion");
      await page.emulateMedia({reducedMotion:"no-preference"});
      await page.goto(url.href,{waitUntil:"domcontentloaded",timeout:45000});
      await button("停止").waitFor();
      assert.equal(await page.locator(".loop-speed option:checked").innerText(),"1周 95分");
      const time = await page.locator(".playback-clock").innerText();
      await page.waitForFunction(t=>document.querySelector(".playback-clock").textContent !== t,time);
      await button("カレンダー").click();
      await button("再生").waitFor();
      await page.emulateMedia({reducedMotion:"reduce"});
      await page.reload({waitUntil:"domcontentloaded",timeout:45000});
      await button("再生").waitFor();
      assert.deepEqual(events.filter(e=>e.error),[]);
      console.log(width,"header pass");
    } catch(error) {
      console.log(await page.locator("body").innerText(),events.slice(-3));
      throw error;
    } finally {await context.close();}
  }
} finally {await browser.close();}
