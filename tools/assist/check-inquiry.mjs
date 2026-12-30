import assert from "node:assert/strict";
import {mkdirSync} from "node:fs";
import {launch,open,observe} from "../conversation-scenarios/browser.mjs";
mkdirSync(".artifacts/assist",{recursive:true});
const browser=await launch();
try {
  for (const width of [1280,390]) {
    const context=await browser.newContext({viewport:{width,height:840},serviceWorkers:"block"});
    const events=[];
    const page=await open(context,{extraDates:["2026-06-01","2026-05-25","2026-06-06","2026-05-30","2026-05-23","2026-05-16"],
      adjustCount:r=>({...r,passingCount:r.observedDateJst==="2026-06-13" && r.hourJst===13 ?
        (r.locationId==="09" ? 50 : 150) : 100})},events);
    await page.getByRole("button",{name:"入力サポート",exact:true}).click();
    const ask=page.getByLabel("人通りを調べる");
    const panel=page.locator(".as-events");
    const before=(await observe(page)).map;
    await ask.fill("今日のマルート前、何かあった？");
    await ask.press("Enter");
    await page.getByRole("group",{name:"調べたい内容"}).waitFor();
    await page.screenshot({path:".artifacts/assist/event-choice-"+width+".png"});
    await page.getByRole("button",{name:"人通りの変化を見る"}).click();
    await panel.getByText(/50件減/).waitFor({timeout:4000});
    await page.waitForTimeout(650);
    assert.deepEqual((await observe(page)).map,before);
    await page.screenshot({path:".artifacts/assist/event-change-"+width+".png"});
    await page.getByRole("button",{name:"イベントを探す"}).click();
    await panel.getByText(/開催情報/).first().waitFor();
    assert.equal(await panel.locator("select").count(),0);
    assert.deepEqual((await observe(page)).map,before);
    await ask.fill("今週末、総曲輪で何かある？");
    await panel.getByText(/スゴ技/).first().waitFor({timeout:4000});
    await ask.fill("今日なんでこんなに人多いの？");
    await panel.locator("select").selectOption("17");
    await panel.getByText(/50件増/).waitFor({timeout:4000});
    assert.match(await panel.innerText(),/13時台/);
    await panel.locator("summary").click();
    assert.match(await panel.locator(".as-event-hour").filter({hasText:"13時"}).innerText(),/\+50件/);
    await ask.fill("6月1日の総曲輪のイベント");
    await panel.getByText("前週と比較",{exact:true}).first().click({timeout:4000});
    await page.locator(".as-daily").waitFor({timeout:4000});
    assert.deepEqual(events.filter(e=>e.error),[]);
    console.log(width,"OK");
    await context.close();
  }
} finally {await browser.close();}
