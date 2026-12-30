import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import { launch, open } from "../conversation-scenarios/browser.mjs";

const dates = ["2026-05-24","2026-05-25","2026-05-26","2026-05-31","2026-06-01","2026-06-02"];
mkdirSync(".artifacts/assist",{recursive:true});
const browser = await launch();
try {
  for (const width of [1280,390]) {
    const context = await browser.newContext({viewport:{width,height:840},serviceWorkers:"block"});
    const events = [];
    const page = await open(context, {extraDates:dates,adjustCount:row=>({
      ...row, passingCount:row.observedDateJst >= dates[3] ? 150 : 100,
    })},events);
    page.setDefaultTimeout(6000);
    const button = name=>page.getByRole("button",{name,exact:true});
    const ask = page.getByLabel("人通りを調べる");
    try {
      await button("入力サポート").click();
      await page.locator(".event-areas summary").click();
      await page.locator(".event-areas button").filter({hasText:"スゴ技"}).click();
      const overview = page.getByRole("region",{name:"イベント概要"});
      await overview.waitFor();
      const analysis = page.locator(".as-panel");
      if (width === 390) {
        assert.equal(await analysis.isVisible(),false);
      } else {
        const card = await overview.boundingBox();
        const dock = await analysis.boundingBox();
        assert.ok(card && dock && card.x + card.width <= dock.x);
      }
      await button("概要を閉じる").click();
      await analysis.waitFor();
      await ask.fill("山王まつりの総曲輪の人通りは？");
      await button("総曲輪フェリオ").click();
      await button("前週と比較").waitFor();
      await ask.fill("前の週と比較して");
      await button("開催期間のみ").waitFor();
      const panel = page.locator(".as-daily");
      assert.match(await panel.innerText(),/8,550件/);
      assert.match(await panel.innerText(),/\+50%/);
      await page.screenshot({timeout:60000,path:".artifacts/assist/events-"+width+".png"});
      if (await button("完了").isVisible()) await button("完了").click();
      await button("結果の日付").click();
      await page.locator(".as-event").filter({hasText:"山王まつり"}).waitFor();
      await page.locator(".as-sky").first().waitFor();
      await page.screenshot({timeout:60000,path:".artifacts/assist/month-"+width+".png"});
      await button("完了").click();
      await button("クリア").click();
      await button("天気・イベントから選ぶ").click();
      await page.locator(".as-event").filter({hasText:"山王まつり"}).click();
      await button("反映").click();
      await page.getByLabel("地点A").selectOption("17");
      await button("前週と比較").click();
      await button("開催期間のみ").waitFor();
      assert.match(await panel.innerText(),/8,550件/);
      await ask.fill("夕方の20代だけだと？");
      await panel.getByText("0件",{exact:true}).first().waitFor();
      assert.doesNotMatch(await panel.innerText(),/%/);
      assert.equal(events.some(e=>e.error),false);
    } catch(error) {
      console.log(await page.locator("body").innerText(),events.slice(-4));
      throw error;
    }
    await context.close();
  }
} finally { await browser.close(); }
