// Standalone synthetic replay through the normal panel. No external requests.
import assert from "node:assert/strict";
import { openPanel, launch } from "./browser.mjs";

const browser = await launch();
try {
  for(const width of [1280,390]) {
    const {page, errors} = await openPanel(browser, width, true);
    const start=()=>page.evaluate(()=>window.start());
    const maps=()=>page.evaluate(()=>window.trace.maps);
    const ask=async(q,ms=700)=>{
      await page.getByLabel("人通りを調べる").fill(q);
      await page.waitForTimeout(ms);
      assert.deepEqual(errors,[]);
      return (await page.locator(".as-events:visible, .as-event-answer:visible, .as-daily:visible").allInnerTexts()).join("\n");
    };
    await start();
    const query="12月29日、グランドプラザでは何かやってた？";
    for (const q of [query,"12月29日のグランドプラザのイベント"]) {
      const result=await ask(q);
      assert.match(result,/エコリンク/);assert.doesNotMatch(result,/駅の催し/);
    }
    for(const q of ["それは何時から？","29日は？"]) assert.match(await ask(q),/開始時刻は未確認/);
    assert.deepEqual(await maps(),[]);
    assert.match(await ask("その会場の近くの人通りは？"),/1,200件|1200件/);
    assert.deepEqual((await maps())[0].places,["17"]);
    await start();
    const peak="12月29日のエコリンクの近くはいつ人通りが多かった？";
    assert.match(await ask(peak),/16時台.*300件/);
    assert.equal((await maps())[0].hour,16);
    assert.match(await ask("普段より多かった？"),/差 \+200件/);
    assert.match(await ask("一日では？"),/差 -700件/);
    await start();
    await ask("昨日の総曲輪って何かあった？");
    await page.getByRole("button",{name:"イベントを探す"}).click();
    const result=await ask("そのへんの人通りは普段より多かった？");
    assert.match(result,/総曲輪・西町/);
    assert.equal(await page.locator(".as-events article").count(),14);
    assert.deepEqual(await maps(),[]);
    await start();
    await ask(query);
    await page.getByRole("button",{name:"地図で見る"}).click();
    assert.deepEqual(await page.evaluate(()=>window.focused),{date:"2026-12-29",venue:"グランドプラザ"});
    // Match the panel remount when the venue map closes.
    await page.evaluate(()=>window.reopen());
    await page.waitForTimeout(900);
    assert.deepEqual((await maps())[0].places,["17"]);
    await start();
    await page.evaluate(()=>window.delay(850));
    await ask(peak,600);
    assert.match(await ask(query,1050),/エコリンク/);
    assert.deepEqual(await maps(),[]);
    assert.match(await ask("それは何時から？"),/開始時刻は未確認/);
    console.log(width,"dialogue OK");
    await page.close();
  }
} finally {await browser.close();}
