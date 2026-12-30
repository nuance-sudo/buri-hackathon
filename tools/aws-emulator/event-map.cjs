// The browser runs the real Vite map. Only Cognito/API Gateway claims and
// unrelated analytics responses are fixtures. The API handler reads emulator S3.
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { chromium } = require(require.resolve("playwright", {paths:[path.resolve("tools/loop"), __dirname]}));
const { buildSync } = require("esbuild");

async function run() {
  assert.match(process.env.AWS_ENDPOINT_URL, /^https:\/\/127\.0\.0\.1:\d+$/);
  const root = path.resolve("apps/web");
  const { createServer } = await import(path.join(root, "node_modules/vite/dist/node/index.js"));
  const output = path.resolve(".artifacts/event-map.cjs");
  buildSync({entryPoints:["src/api/toyama-lambda.ts"], bundle:true, platform:"node",
    external:["@duckdb/node-api"], outfile:output});
  const { handler } = require(output);
  const raw = JSON.parse(fs.readFileSync("docs/map-prototype.html","utf8")
    .split('id="pedestrian-data">')[1].split("</script>")[0]);
  const server = await createServer({root, envFile:false, logLevel:"error",
    plugins:[{name:"test-preview",enforce:"pre",load(id) {
      if (id === path.join(root,"src/main.tsx")) return `
        import { createRoot } from 'react-dom/client';
        import { jsx } from 'react/jsx-runtime';
        import { PreviewAuthProvider } from '/src/api/client.ts';
        import { ConversationMap } from '/src/conversation/ConversationMap.tsx';
        import '/src/styles.css';
        import '/src/pulse/simple-map.css';
        createRoot(document.getElementById('root')).render(jsx(PreviewAuthProvider,{
          value:{apiOrigin:location.origin,token:'local',onUnauthorized(){}},children:jsx(ConversationMap,{})
        }));
      `;
    }}],
    server:{host:"127.0.0.1",port:0,hmr:false}, define:{
      "import.meta.env.VITE_TEAM_PREVIEW":'"true"', "import.meta.env.VITE_EVENT_AREAS":'"true"',
      "import.meta.env.VITE_PUBLIC_SITE":'"false"', "import.meta.env.VITE_DEFAULT_BASEMAP":'"city-3d"',
    }});
  await server.listen();
  const origin = server.resolvedUrls.local[0].replace(/\/$/,"");
  const b = await chromium.launch({executablePath:process.env.CHROMIUM_PATH,
    args:["--enable-unsafe-swiftshader","--use-gl=angle","--use-angle=swiftshader"]});
  try {
    const page = await b.newPage({viewport:{width:920,height:635}});
    page.setDefaultTimeout(20000);
    const errors = [];
    page.on("pageerror", e=>(console.error(e.message),errors.push(e.message)));
    let calls = 0;
    let offline = false;
    await page.addInitScript(()=>{
      const delay = window.setTimeout;
      window.setTimeout = (fn,ms,...rest) => ms === 900000
        ? delay(()=>{window.nextPoll=fn},0) : delay(fn,ms,...rest);
    });
    await page.route("**/*",async route=>{
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname === "/event-areas") {
        if (offline) return route.fulfill({status:503,json:{}});
        const requestContext = {http:{method:"GET",path:url.pathname},authorizer:{jwt:{
          claims:{token_use:"access",client_id:"local"},scopes:["toyama-preview/read"]}}};
        assert.equal(route.request().headers().authorization,"Bearer local");
        const res = await handler({requestContext,headers:{origin:process.env.ALLOWED_ORIGIN}});
        assert.equal(res.statusCode,200);
        const rows = JSON.parse(res.body).rows;
        assert.equal(rows.length,calls++ ? 27 : 25);
        return route.fulfill({status:res.statusCode,headers:res.headers,body:res.body});
      }
      const date = url.searchParams.get("dateFrom");
      const mock = {
        "/locations":{items:raw.sites.map(s=>({locationId:s.id,areaId:s.areaId,displayName:s.name,
          longitude:s.position[0],latitude:s.position[1],locationType:"camera"}))},
        "/pedestrian-dates":{items:Object.keys(raw.counts).map(observedDateJst=>({observedDateJst,validLocationCount:27}))},
        "/forecast":{days:[]},
        "/pedestrian-counts":{items:Object.entries(raw.counts[date]??{}).flatMap(([locationId,values])=>
          values.map((passingCount,i)=>({locationId,hourJst:i+5,observedDateJst:date,passingCount,qualityFlag:"ok"})))},
      }[url.pathname];
      if(mock || /^\/[a-z-]+$/.test(url.pathname))
        return route.fulfill({json:mock??{items:[]},headers:{"x-snapshot-version":"offline"}});
      return route.continue();
    });
    await page.goto(origin);
    await page.waitForFunction(()=>!!window.nextPoll);
    assert.equal(calls,1);
    const selectDay = async date => {
      await page.locator('button[aria-label="カレンダー"]').click();
      await page.selectOption('select[aria-label="表示する月"]',date.slice(0,7));
      await page.locator('button[aria-label="'+date+'"]').click();
      await page.locator(".as-done").click();

    };
    const checkAreas = async (date,n) => {
      await page.waitForFunction(n=>document.querySelector(".event-areas summary")?.textContent===`開催エリア · ${n}か所`,n);
      assert.equal(await page.locator(".event-number").count(),n);
      console.error(date,n,"areas");
    };
    const refresh = async () => {
      await page.evaluate(()=>{const poll=window.nextPoll; delete window.nextPoll; poll()});
      await page.waitForFunction(()=>!!window.nextPoll);
    };
    await selectDay("2027-01-11");
    await checkAreas("2027-01-11",9);
    console.log("READY");
    await new Promise(resolve=>process.stdin.once("data",resolve));
    process.stdin.pause();
    await refresh();
    assert.equal(calls,2);
    await checkAreas("2027-01-11",10);
    offline = true;
    await refresh();
    await checkAreas("2027-01-11",10);
    for (const [date,n] of [["2027-01-08",9],["2027-01-09",9],["2027-01-10",10],["2026-12-30",10]]) {
      await selectDay(date);
      await checkAreas(date,n);
    }
    await page.locator('.event-number[title*="富山大和"]').first().click();
    await page.locator(".event-overview article").nth(1).waitFor();
    assert.equal(await page.locator(".event-overview article").count(),2);
    assert.deepEqual(errors,[]);
    await page.screenshot({path:".artifacts/event-map-local.png"});
    console.log("Overview OK");
  } finally { await b.close(); await server.close(); }
}
run().catch(e=>{console.error(e);process.exit(1)});
