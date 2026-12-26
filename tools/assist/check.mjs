import assert from "node:assert/strict";
import { launch, observe, open } from "../conversation-scenarios/browser.mjs";
import { mkdirSync } from "node:fs";

mkdirSync(".artifacts/assist",{recursive:true});
const browser = await launch();
try {
  for (const width of [1280,390]) {
    const events = [];
    const context = await browser.newContext({viewport:{width,height:840},serviceWorkers:"block"});
    const page = await open(context, {
      adjustCount: row => ({ ...row, passingCount: (row.locationId === "09" ? 240 : 100) + row.hourJst
        + (row.observedDateJst === "2026-06-12" && row.locationId === "09" ? 17 : 0) }),
    },events);
    page.setDefaultTimeout(30000);
    const button = name => page.getByRole("button",{name,exact:true});
    const field = page.getByLabel("人通りを調べる");
    const wait = text => page.locator(".as-panel").getByText(text).first().waitFor();
    const shot = name => page.screenshot({path:".artifacts/assist/"+width+"-"+name+".png"});
    const map = async () => (await observe(page)).map;
    try {
      await button("入力サポート").click();
      await field.waitFor();
      await button("閉じる").click();
      const launcher = button("まちの動き");
      const centered = async locator => {
        const box = await locator.boundingBox();
        assert(box && Math.abs(box.x + box.width / 2 - width / 2) < 3, "centered search");
      };
      await centered(launcher);
      await launcher.click();
      await field.waitFor();
      assert(await field.evaluate(el => document.activeElement === el));
      await centered(page.locator(".as-panel"));
      const start = await map();
      const anchor = (await field.boundingBox()).y;
      const second = page.getByLabel("地点B");
      await field.fill("マルート前");
      assert.equal(await second.count(), 0);
      await wait(/251件/);
      await field.dispatchEvent("compositionstart");
      await field.fill("マルート前とき");
      assert.equal(await second.count(), 0);
      await field.press("Enter");
      await field.fill("マルート前と");
      await field.dispatchEvent("compositionend");
      await second.waitFor();
      for (const phrase of ["マルート前と北", "マルート前と北口"]) {
        await field.fill(phrase);
        assert.equal(await second.inputValue(), "");
        assert.equal(await page.getByLabel("地点A").inputValue(), "09");
        assert(Math.abs((await field.boundingBox()).y - anchor) < 2, "stable search field");
      }
      await button("北口・西").waitFor();
      await field.fill("マルート前");
      assert.equal(await second.count(), 0);
      await field.fill("総曲輪と");
      await button("総曲輪フェリオ").click();
      await field.fill("総曲輪と北口");
      assert.equal(await page.getByLabel("地点A").inputValue(), "17");
      await field.fill("マルート前と北口・中央の20代");
      assert.equal(await page.getByLabel("入力の属性").inputValue(), "2");
      assert.equal(await page.locator(".as-reading").count(), 2);
      if (width === 390) {
        // Simulate a keyboard reducing the visual viewport without resizing the map.
        await page.evaluate(() => {
          Object.defineProperty(visualViewport,"height",{configurable:true,value:490});
          visualViewport.dispatchEvent(new Event("resize"));
        });
        const box = await field.boundingBox();
        assert(box.y > 0 && box.y + box.height < 490);
        await page.evaluate(() => {
          delete visualViewport.height;
          visualViewport.dispatchEvent(new Event("resize"));
        });
      }
      assert.deepEqual(await map(),start);
      await field.fill("マルート前と駅の北側を比較");
      await button("北口・中央").waitFor();
      assert.deepEqual(await map(),start);
      await wait(/選択待ち/);
      await field.dispatchEvent("compositionstart");
      await field.press("Enter");
      await field.dispatchEvent("compositionend");
      assert.deepEqual(await map(),start);
      await shot("draft");
      await button("北口・中央").click();
      await wait(/マルート前が 140件多い/);
      const result = await map();
      assert.deepEqual(result.pins.map(([id,tag]) => tag+id).sort(),["A09","B04"]);
      await shot("result");
      const panel = await page.locator(".as-panel").boundingBox();
      for (const id of ["04","09"]) {
        const pin = await page.locator('[data-location="'+id+'"]').boundingBox();
        assert(pin && pin.y > 0 && pin.y + pin.height < panel.y, "both pins visible above the result");
      }
      await button("前日と比較").click();
      await wait(/-17件/);
      await wait(/17件縮ま/);
      assert.equal(await page.locator(".as-deltas b").count(),2);
      assert.deepEqual(await map(),result);
      await button("‹ 前日").click();
      await wait(/157件多い/);
      assert.equal((await map()).date,"2026-06-12");
      await page.getByLabel("結果の属性").selectOption("3");
      await wait(/北口・中央が 3件多い/);
      await page.locator(".as-plot button").nth(8).click();
      await wait(/マルート前が 6件多い/);
      assert.equal((await map()).hour,"13");
      await button("比較を解除").click();
      await wait(/マルート前　12件/);
      await button("＋ 比較地点を追加").click();
      await page.locator('[data-location="04"]').evaluate(el => el.click());
      await wait(/マルート前が 6件多い/);
      await field.fill("総曲輪の若い人の人通り");
      await button("総曲輪フェリオ").click();
      await button("30代").click();
      await wait(/総曲輪フェリオ　6件/);
      await field.fill("マルート前の午後");
      await button("午後 12〜23時台").click();
      await wait(/12〜23時台 合計の延べ通過数/);
      await field.fill("マルート前のハロウィン");
      await wait(/収録|ありません/);
      await field.press("Escape");
      await field.fill("マルート前は何時が一番多い？");
      await wait(/ピーク 13時台/);
      await field.fill("マルート前は全年代で何時が一番多い？");
      await wait(/ピーク 23時台/);
      await button("地図に表示").click();
      await wait(/最多の時間帯/);
      assert.equal((await map()).hour,"23");
      await field.fill("通過数ランキング");
      assert.equal(await page.locator(".as-reading").count(), 3);
      await field.press("Enter");
      await page.locator(".as-meter").nth(4).waitFor();
      await field.fill("明日の富山駅の人通り");
      await button("マルート前").click();
      await wait(/マルート前　4,446件/); // 19 observation hours × 234
      await field.fill("13時");
      await wait(/マルート前　234件/);
      assert.equal((await map()).forecast,true);
      await button("クリア").click();
      await field.fill("マルート前と北口・中央");
      await field.press("Enter");
      await wait(/140件多い/);
      assert.equal(events.filter(e => e.input || e.error).length,0);
      assert.equal(await page.locator(".as-panel").evaluate(e => e.scrollWidth > e.clientWidth),false);
      await button("前週との差を分析").click();
      await wait(/固定応答/);
      await button("出店の候補時間").click();
      await page.waitForFunction(() => document.querySelector(".as-ai [role=status]")?.innerText.includes("23時"));
      assert.deepEqual(events.filter(e=>e.input).map(e=>e.input.history),[[],[]]);
      assert.deepEqual(events.filter(e=>e.error),[]);
      assert.deepEqual(await map(),result);
      await button("会話に戻る").click();
      await page.getByRole("textbox",{name:"メッセージ"}).waitFor();
      console.log(width,"pass");
    } catch(error) {
      console.log(await page.locator("body").innerText().then(t=>t.slice(-650)),events.filter(e=>e.error || e.input).slice(-2));
      await shot("failure");
      throw error;
    } finally { await context.close(); }
  }
} finally { await browser.close(); }
