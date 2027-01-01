import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { launch,openPanel } from "./browser.mjs";

const browser=await launch();
try {
  mkdirSync(".artifacts/event-flow",{recursive:true});
  for (const width of [1280,390]) {
    const {page,errors}=await openPanel(browser,width,true);
    await page.evaluate(()=>{window.setupVenues();window.start();});
    const input=page.getByLabel("人通りを調べる");
    const button=name=>page.getByRole("button",{name});
    const venue="富山駅北口広場";
    try {
      await input.fill("イルミネーション");
      const candidate=button(/富山駅イルミネーション/);
      await candidate.waitFor();
      assert.equal(await candidate.count(),1);
      await candidate.click();
      await button("2会場を地図で見る").waitFor();
      assert.equal(await page.locator(".as-events article").count(),2);
      await page.screenshot({path:`.artifacts/event-flow/venues-${width}.png`});
      await button("2会場を地図で見る").click();
      assert.deepEqual(await page.evaluate(()=>window.focused),[venue,"富山駅南口広場"]);
      await input.fill("両方の人通りを比較");
      await button("2会場の人通りを比較").click();
      await page.waitForFunction(()=>window.trace.maps.length);
      const plan=await page.evaluate(()=>window.trace.maps.at(-1));
      assert.equal(plan.view,"compare");
      assert.deepEqual(plan.places,["04","10"]);
      await page.evaluate(()=>window.start());
      await input.fill("北口のイルミネーション");
      await button(/富山駅イルミネーション/).click();
      await button("地図で見る").click();
      assert.deepEqual(await page.evaluate(()=>window.focused),[venue]);
      assert.deepEqual(errors,[]);
      console.log(width,"venues OK");
    } catch (error) {
      console.error(await page.locator("body").innerText());
      throw error;
    } finally {await page.close();}
  }
} finally {await browser.close();}
