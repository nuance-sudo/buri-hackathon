// Standalone synthetic replay through the normal panel. No external requests.
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {build} from "esbuild";
import {chromium} from "../../../loop/node_modules/playwright/index.mjs";
const dir="tools/conversation-eval/assist-b";
const fixture=`
import {straightLineRing} from "../../../src/events/ring.ts";
const day29="2026-12-29";
testMap.dialogue={current:undefined};
testMap.nearbyRequest={current:false};
testMap.show=(date,focus)=>{window.focused={date,venue:focus.venue};};
data.calendar.today="2026-12-30";
data.calendar.latest=day29;
data.days.clear();
for (const n of ["01","08","15","22","29","30"]) {
  data.days.set("2026-12-"+n,{hasAttributes:true,observe(s,h){
    return n==="29" ? (h===16?300:50) : 100;
  }});
}
data.calendar.observed=new Set(data.days.keys());
data.sites.forEach((s,i)=>Object.assign(s,{longitude:i===16?137.214615:137.217+i/10000,latitude:36.689072}));
testMap.rows=[["駅の催し","富山駅",137.213,36.701],["エコリンク","グランドプラザ",137.214615,36.689072]]
.map(([name,venue,x,y])=>({item:{name,venue,date:"2026-12-20",end_date:"2027-01-10",
  start_at:"2026-12-20T10:00:00+09:00",end_at:"2027-01-10T20:00:00+09:00"},
  labels:[venue],sources:new Set(),rings:[straightLineRing([x,y],80)]}));
window.reopen=()=>{testMap.nearbyRequest.current=true; window.start("N",[],0,null,"local");};
window.delay=ms=>{data.ensureMeasurements=()=>new Promise(r=>setTimeout(r,ms));};
`;
const code=readFileSync(dir+"/panel.jsx","utf8")
  .replace('const december = fixture();',fixture+'\nconst december = fixture();')
  .replace('return mode==="C" ? <MapDates.Provider','return mode==="local" ? <MapDates.Provider')
  .replace('return {view:p.view,','return {view:p.view,hour:p.hour,');
const bundle=await build({stdin:{contents:code,resolveDir:dir,loader:"jsx"},bundle:true,
  write:false,jsx:"automatic",nodePaths:["apps/web/node_modules"],define:{"import.meta.env":"{}"},loader:{".css":"text"}});
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE});
try {
  for(const width of [1280,390]) {
    const page=await browser.newPage({offline:true,viewport:{width,height:840},timezoneId:"Asia/Tokyo"});
    const errors=[];
    page.on("pageerror",e=>errors.push(e.message));
    await page.addScriptTag({content:bundle.outputFiles[0].text});
    const start=()=>page.evaluate(()=>window.start("N",[],0,null,"local"));
    const maps=()=>page.evaluate(()=>window.trace.maps);
    const ask=async(q,ms=700)=>{
      await page.getByLabel("人通りを調べる").fill(q);
      await page.waitForTimeout(ms);
      assert.deepEqual(errors,[]);
      return page.locator(".as-panel").innerText();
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
