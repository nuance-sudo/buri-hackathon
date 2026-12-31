// Serve a public-mode build on loopback. Only static app assets leave the browser.
import assert from "node:assert/strict";
import { chromium } from "playwright";
import { fixtureResponses } from "./conversation-fixture.mjs";

const origin = new URL(process.argv[2]).origin;
assert.match(origin, /^http:\/\/127\.0\.0\.1:\d+$/);
const browser = await chromium.launch({
  executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE, args:["--enable-unsafe-swiftshader"],
});
// Center the synthetic venue on the catalog point so nearest-site lookup is eligible.
const plaza = [137.214615,36.689072];
const ring = [[-1,-1],[1,-1],[1,1],[-1,1],[-1,-1]].map(([x,y])=>[plaza[0]+x*0.0004,plaza[1]+y*0.0004]);
const rows = [
  {name:"エコリンク",venue:"グランドプラザ",date:"2026-12-12",end_date:"2027-01-11"},
  {name:"ガウディ：合成タイトル Exhibit",category:"exhibition",venue:"富山市ガラス美術館",
    date:"2026-11-29",end_date:"2027-01-22"},
].map((item,i)=>({item,labels:[item.venue],
  rings:[i===0 ? ring : [[137.214,36.69],[137.215,36.69],[137.215,36.691],[137.214,36.69]]],sources:[]}));
const feed = {version:1,rows};
const fixture = fixtureResponses({
  fullDay:true, extraDates:[21,22,28,29].map(d=>"2026-12-"+d),
  adjustCount:r=>({...r, passingCount:Number(r.locationId)+Number(r.observedDateJst.slice(-2))}),
});

async function check(width) {
  const page = await browser.newPage({viewport:{width,height:840}, timezoneId:"Asia/Tokyo"});
  page.setDefaultTimeout(18000);
  await page.clock.install({time:new Date("2026-12-31T00:00:00Z")});
  const errors = [];
  page.on("pageerror",e=>errors.push(e.message));
  await page.route("**/*",async route=>{
    const u = new URL(route.request().url());
    if (u.pathname==="/assets/map-events.json") return route.fulfill({json:feed});
    if (u.origin===origin) return route.continue();
    if (route.request().method()!=="GET") return route.abort();
    const path=u.pathname.replace(/^\/event\//,"/");
    const json=path==="/status"?{open:true,nextChangeMs:600000}:path==="/event-areas"?feed:fixture(path,u.searchParams);
    if (path==="/map-bootstrap" || path==="/locations") {
      if (path==="/map-bootstrap") {
        json.date="2026-12-29";
        const period=new URLSearchParams({dateFrom:json.date,dateTo:json.date});
        json.counts=fixture("/pedestrian-counts",period);
        json.weather=fixture("/weather-hourly",period);
      }
      const sites=(json.locations??json).items;
      Object.assign(sites.find(s=>s.locationId==="23"),{longitude:plaza[0],latitude:plaza[1]});
    }
    return route.fulfill({json,headers:{"access-control-allow-origin":origin,
      "access-control-expose-headers":"x-snapshot-version","x-snapshot-version":"fixture","cross-origin-resource-policy":"cross-origin"}});
  });
  await page.goto(origin+"/?basemap=offline-grid&motion=reduce",{waitUntil:"domcontentloaded"});
  const button = name=>page.getByRole("button",{name,exact:true}).first();
  await button("地図を開く").click({timeout:15000});
  const input = page.getByLabel("人通りを調べる");
  await page.locator(".launch-copilot, .as-input input").first().waitFor({timeout:20000});
  if (!await input.isVisible()) await page.locator(".launch-copilot").click({timeout:30000});
  const panel=page.locator(".as-panel");
  const ask=async text=>{
    await input.fill(text);
    await page.locator('.as-panel[data-stage="result"]').waitFor();
  };
  async function run(label,fn) {
    try {
      if (await button("クリア").isVisible()) {
        await button("クリア").click();
        await page.locator('.as-panel[data-stage="start"]').waitFor();
      }
      await fn();
      console.log(width,label,"PASS");
    } catch(e) {
      console.error(width,label,e.message.slice(0,250),(await panel.innerText()).slice(0,450));
      process.exitCode=1;
    }
  }
  for (const action of ["12月28日にして","前日","‹ 前日"]) await run(action, async()=>{
    await input.fill("12月29日のエコリンク");
    const card=page.locator(".as-events article").filter({hasText:"エコリンク"});
    await card.getByRole("button",{name:"マツイ電器を前週と比較",exact:true}).click();
    const answer=page.locator(".as-event-answer");
    const daily=page.locator(".as-daily");
    await daily.getByText(/12\/29/).first().waitFor();
    assert.match(await answer.innerText(),/エコリンク · マツイ電器/);
    assert.match(await daily.innerText(),/12\/29[^\d]+988件[\s\S]*12\/22[^\d]+855件/);
    if (action.startsWith("‹")) await button(action).click();
    else await ask(action);
    await daily.getByText(/12\/28/).first().waitFor();
    assert.match(await answer.innerText(),/エコリンク · マツイ電器[\s\S]*前週との差 \+133件/);
    assert.match(await daily.innerText(),/12\/28[^\d]+969件[\s\S]*12\/21[^\d]+836件/);
  });
  for (const pair of [true,false]) await run(pair?"compare→rank":"clear→rank",async()=>{
    if (pair) {
      await ask("12月28日のマルート前と地下道南口を比較");
      assert.match(await panel.innerText(),/2026\/12\/28/);
      await ask("12月29日にして");
      assert.match(await panel.innerText(),/2026\/12\/29/);
      assert.match(await page.locator(".as-result").innerText(),/マルート前[\s\S]*地下道南口/);
      assert.match(await panel.innerText(),/2地点の比較/);
    }
    await ask("12月29日に一番人が多かった地点は？");
    assert.match(await panel.innerText(),/通過数ランキング/);
    assert.match(await page.locator(".as-result .as-meter").first().innerText(),/ミニ工房\s+1,064件/);
  });
  await run("manual event choice",async()=>{
    await input.fill("イベントの影響で人通りが増えた？");
    const choice=panel.getByRole("group",{name:"調べたい内容"});
    await choice.getByRole("button",{name:"イベントを探す"}).waitFor();
    await choice.getByRole("button",{name:"人通りの変化を見る"}).click();
    await panel.getByText(/人通りの変化と周辺イベント/).waitFor();
  });
  await run("venue follow-ups",async()=>{
    await input.fill("12月29日、グランドプラザでは何かやってた？");
    const cards=page.locator(".as-events article");
    await cards.getByText("エコリンク",{exact:true}).waitFor();
    assert.equal(await cards.count(),1);
    assert.match(await cards.innerText(),/2026-12-29 · グランドプラザ/);
    for(const q of ["それは何時から？","29日は？"]){
      await input.fill(q);
      await page.getByText("この日の開始時刻は未確認です。",{exact:true}).waitFor();
      assert.match(await page.locator(".as-events").innerText(),/エコリンク · 2026-12-29/);
    }
    await input.fill("12月29日のグランドプラザのイベント");
    await cards.getByText("エコリンク",{exact:true}).waitFor();
    assert.equal(await cards.count(),1);
    await cards.getByRole("button",{name:"地図で見る"}).click();
    await button("周辺の人通り").click();
    const answer=page.locator(".as-event-answer");
    await answer.waitFor();
    assert.match(await answer.innerText(),/エコリンク · マツイ電器[\s\S]*2026-12-29 988件/);
  });
  await run("exhibition",async()=>{
    await input.fill("ガウディ展のとき人通りは？");
    const card=page.locator(".as-events article").filter({hasText:"ガウディ："});
    assert.match(await card.innerText(),/富山市ガラス美術館/);
    assert.match(await card.innerText(),/2026-11-29.*2027-01-22/);
    assert.match(await card.innerText(),/2026-12-29 · 富山市ガラス美術館/);
    await card.getByRole("button",{name:/の人通り/}).first().waitFor();
    await card.getByRole("button",{name:"地図で見る"}).click();
    const marker=page.locator(".event-focus");
    assert.equal(await marker.innerText(),"富山市ガラス美術館");
    await marker.click();
    assert.match(await page.getByRole("region",{name:"イベント概要"}).innerText(),/ガウディ：/);
  });
  assert.deepEqual(errors,[]);
  await page.close();
}
try {
  for (const width of [1280,390]) await check(width);
} finally { await browser.close(); }
