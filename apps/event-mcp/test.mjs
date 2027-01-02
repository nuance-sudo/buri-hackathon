import hoursSample from "./sample-hours.json" with {type:"json"};
import test from "node:test";
import assert from "node:assert/strict";
import { once } from "node:events";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { intake } from "./server.ts";

const token = "synthetic".repeat(5);
const headers = {authorization: "Bearer "+token};
const run = {run_id:"20010210-0800",status:"success"};
const item = {name:"試験市",venue:"合成広場",date:"2001-02-10",event_status:"scheduled",
  source_type:"organizer_x",source_url:"https://x.com/example/status/123"};
const batch = {...run,discovered_by:"grok-x",items:[item]};
async function open(t, writer) {
  const objects = new Map();
  const server = intake(async()=>token, writer ?? (async(k,b)=>{
    if (objects.has(k)) return "duplicate";
    objects.set(k, JSON.parse(b));
    return "saved";
  }));
  server.listen(0,"127.0.0.1");
  await once(server,"listening");
  const url = new URL("http://127.0.0.1:"+server.address().port+"/mcp");
  const client = new Client({name:"test",version:"1"});
  t.after(async()=>{await client.close();server.close();server.closeAllConnections()});
  await client.connect(new StreamableHTTPClientTransport(url,{requestInit:{headers}}));
  return {url,objects,client,call: (args,name="save_event_candidates")=>client.callTool({name,arguments:args})};
}
const read = r=>JSON.parse(r.content[0].text);
test("initial candidates and blind discovery",async t=>{
  const {client,call}=await open(t);
  const tools = (await client.listTools()).tools.map(t=>t.name);
  assert.equal(tools.length,5);
  assert.ok(!tools.includes("list_upcoming_events"));
  const rows = read(await call({},"list_sources"));
  assert.equal(new Set(rows.map(r=>new URL(r.url).href)).size,45);
  assert.deepEqual(["station","sogawa","regional"].map(a=>rows.filter(r=>r.area===a).length),[13,19,13]);
  assert.ok(read(await call({},"list_venues")).sogawa.includes("富山大和"));
});
test("retry, cancellation, new run and cross-channel provenance",async t=>{
  const {objects,call}=await open(t);
  assert.equal(read(await call(batch)).result,"saved");
  assert.equal(read(await call(batch)).result,"duplicate");
  await call({...batch,items:[{...item,event_status:"cancelled"}]});
  await call({...batch,run_id:"20010210-1900"});
  await call({...batch,discovered_by:"grok-web",items:[{...item,source_url:"https://example.org/a",source_type:"official_web"}]});
  assert.equal(objects.size,4);
  assert.ok([...objects.values()].every(x=>!("verification" in x) && Date.parse(x.fetched_at)));
});
test("empty result and failure are distinct",async t=>{
  const {objects,call}=await open(t);
  await call({...batch,items:[]});
  await call({...batch,items:[],status:"failed",failure:"timeout"});
  assert.deepEqual([...objects.values()].map(v=>v.status),["success","failed"]);
});
test("invalid data never reaches storage",async t=>{
  const {objects,call}=await open(t);
  for(const change of [{source_url:"file:///secret"},{source_url:"https://example.org/"},{date:"2001-02-30"},
    {published_at:"2099-01-01T00:00:00Z"},{is_first_event:true},{text:"post"},{start_at:"2001-02-10T16:00:00Z"}])
    assert.ok((await call({...batch,items:[{...item,...change}]})).isError);
  for(const change of [{run_id:"../test"},{status:"failed"},{items:Array(101).fill(item)},{verification:"verified"}])
    assert.ok((await call({...batch,...change})).isError);
  assert.equal(objects.size,0);
});
test("event batches allow 100 items and split under one run_id; other tools keep 50",async t=>{
  const {objects,call}=await open(t);
  const web=n=>({...batch,discovered_by:"grok-web",items:Array.from({length:n},(_,i)=>({...item,name:"web"+n+"-"+i,
    source_url:"https://example.org/a",source_type:"official_web"}))});
  assert.equal(read(await call(web(74))).count,74);
  assert.equal(read(await call(web(100))).count,100);
  const rest=web(24);
  assert.equal(read(await call(rest)).result,"saved");
  assert.equal(read(await call(rest)).result,"duplicate");
  assert.equal(objects.size,3);
  assert.equal(new Set([...objects.keys()].map(k=>k.split("/")[3])).size,1);
  const url=read(await call({},"list_sources"))[0].url;
  assert.ok((await call({...run,items:Array(51).fill({name:"合成",url:"https://example.org",area:"station",kind:"venue"})},"save_source_candidates")).isError);
  assert.ok((await call({...run,items:Array(51).fill({url,issue:"broken"})},"report_source_issue")).isError);
  assert.equal(objects.size,3);
});
test("source discovery and issue report stay separate",async t=>{
  const {objects,call}=await open(t);
  const url = read(await call({},"list_sources"))[0].url;
  await call({...run,items:[{name:"合成",url:"https://example.org",area:"station",kind:"venue"}]},"save_source_candidates");
  await call({...run,items:[{url,issue:"broken"}]},"report_source_issue");
  assert.deepEqual([...objects.keys()].map(k=>k.split("/")[2]),["candidates","issues"]);
});
test("storage failure is visible without leaking details",async t=>{
  const {call}=await open(t,async()=>{throw Error("private")});
  const result=await call(batch);
  assert.ok(result.isError);
  assert.ok(!JSON.stringify(result).includes("private"));
});
test("bearer, origin and request limit",async t=>{
  const {url}=await open(t);
  for (const [h,body,status] of [[{},"{}",401],[{authorization:"Bearer bad"},"{}",401],
    [{...headers,origin:"https://example.org"},"{}",403],[headers,"a".repeat(262145),413],[headers,"{",400]])
    assert.equal((await fetch(url,{method:"POST",headers:h,body})).status,status);
});
test("map references only for exact names, no client coordinates", async t=>{
  const {call,objects}=await open(t);
  const items=["グランドプラザ","富山駅南北自由通路","富山駅周辺","富山市民プラザ"].map(venue=>({...item,venue}));
  await call({...batch,items});
  const refs=[...objects.values()][0].items.map(i=>i.venue_reference);
  assert.equal(refs[0].coordinatePrecision,"street_address_reference");
  assert.equal(refs[1].coordinatePrecision,"station_reference");
  assert.equal(refs[2],null);
  assert.equal(refs[3].name,"富山市民プラザ");
  assert.ok((await call({...batch,items:[{...item,venue_reference:refs[0]}]})).isError);
});

import sample from "./sample.json" with {type:"json"};
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { knownAt } from "./observations.ts";
const example = sample.items[0];
const count = example.observations[0];
const withItem = patch => ({...sample,items:[{...example,...patch}]});

test("v2 preserves editions, admission, opening and resolved venue, isolates test data",async t=>{
  const {objects,call}=await open(t);
  assert.equal(read(await call(sample)).storage,"test");
  const [[key,row]]=objects;
  assert.match(key,/^events\/test\/raw\/grok-web\//);
  assert.equal(row.version,2);
  const e=row.items[0];
  assert.equal(e.observations[0].value,250);
  assert.equal(e.previous_editions[0].observations[0].value,180);
  assert.equal(e.venues[0].venue_reference.name,e.venue);
  assert.equal(e.programme[0].kind,"registration");
  assert.equal("evidence" in e.programme[0],false);
  assert.deepEqual(e.programme[1],example.programme[1]);
  assert.equal(e.conditions.admission,"free");
});
test("registration snapshots within one run survive retries",async t=>{
  const {objects,call}=await open(t);
  for(const value of [10,15,15]) {
    const obs={...count,metric:"registrations",value,observed_at:"2001-02-09T19:"+value+":00+09:00"};
    await call(withItem({observations:[obs]}));
  }
  assert.deepEqual([...objects.values()].map(r=>r.items[0].observations[0].value),[10,15]);
});
test("invalid metrics, locations, previous editions and time ranges are rejected",async t=>{
  const {objects,call}=await open(t);
  for(const patch of [{value:-1},{value:1.2},{scope:"day"},{metric:"views"},
    {metric:"actual_attendance"},{source_url:""},{observed_at:"2099-01-01T00:00:00Z"},
    {published_at:"2001-02-10T00:00:00Z"}])
    assert.ok((await call(withItem({observations:[{...count,...patch}]}))).isError);
  for(const patch of [{expected_attendance:12},{end_date:"2001-02-08"},
    {venues:[{...example.venues[0],reported_point:{latitude:91,longitude:0}}]},
    {previous_editions:[{...example.previous_editions[0],date:example.date}]},
    {is_first_event:true, first_event_evidence:example.source_url}])
    assert.ok((await call(withItem(patch))).isError);
  assert.equal(objects.size,0);
});
test("strict cutoff requires known publication, observation and ingestion",()=>{
  const cutoff="2001-02-09T21:00:00+09:00";
  const late="2001-02-09T21:01:00+09:00";
  assert.equal(knownAt(count,cutoff,cutoff),true);
  assert.equal(knownAt({...count,published_at:null},cutoff,cutoff),false);
  assert.equal(knownAt({...count,observed_at:late},cutoff,cutoff),false);
  assert.equal(knownAt(count,late,cutoff),false);
});
test("standalone stdio smoke without AWS",async t=>{
  const client=new Client({name:"offline",version:"2"});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/kanburi-sandbox.cjs"]}));
  const tools=(await client.listTools()).tools;
  assert.equal(tools.length,5);
  assert.match(JSON.stringify(tools.find(x=>x.name==="save_event_candidates").inputSchema),/previous_editions/);
  for(const expected of ["saved","duplicate"]) {
    const result=read(await client.callTool({name:"save_event_candidates",arguments:sample}));
    assert.equal(result.storage,"memory");
    assert.equal(result.result,expected);
  }
});
test("reported coordinates remain separate and social observations retain their own evidence",async t=>{
  const {call,objects}=await open(t);
  const point={latitude:36,longitude:137};
  const o={...count,metric:"likes",scope:"post",source_kind:"public_post",source_url:item.source_url};
  const result=await call({...batch,items:[{...item,observations:[o],venues:[
    {...example.venues[0],reported_point:point},{name:"未登録",source_url:item.source_url,reported_point:point}]}]});
  assert.equal(read(result).count,1);
  const e=[...objects.values()][0].items[0];
  assert.equal(e.observations[0].source_url,item.source_url);
  assert.notEqual(e.venues[0].venue_reference.latitude,36);
  assert.equal(e.venues[1].venue_reference,null);
  assert.deepEqual(e.venues[1].reported_point,point);
});
test("keywords normalize with NFKC/trim, stay optional, and reject invalid entries",async t=>{
  const {client,call,objects}=await open(t);
  const schema=JSON.stringify((await client.listTools()).tools.find(x=>x.name==="save_event_candidates").inputSchema);
  assert.match(schema,/"keywords"/);
  assert.equal(read(await call(batch)).result,"saved");
  assert.equal("keywords" in [...objects.values()][0].items[0],false);
  const words=["  ｽｹｰﾄ  ","　屋外リンク　","B.LEAGUE","Vol.2","  "+"あ".repeat(24)+"  ","ｶﾞ".repeat(24),"貸靴","夜間営業"];
  const normalized=["スケート","屋外リンク","B.LEAGUE","Vol.2","あ".repeat(24),"ガ".repeat(24),"貸靴","夜間営業"];
  assert.equal(read(await call({...batch,items:[{...item,keywords:words}]})).result,"saved");
  assert.equal(read(await call({...batch,items:[{...item,keywords:normalized}]})).result,"duplicate");
  assert.equal(read(await call({...batch,items:[{...item,keywords:[]}]})).result,"saved");
  const saved=[...objects.values()].map(v=>v.items[0].keywords);
  assert.deepEqual(saved,[undefined,normalized,[]]);
  const countBefore=objects.size;
  for(const keywords of [
    Array(9).fill("スケート"),
    [""],["   "],["　　"],
    ["あ".repeat(25)],["㍻".repeat(13)],
    ["https://x.com"],["http://a.jp"],["ｈｔｔｐｓ：／／a.jp"],["www.example.com"],["example.org"],["t.co/abc"],
    ["スケート\n"],["スケ\nート"],["スケ\tート"],["スケート\u0000"],["スケート\u007f"],["スケート\u0085"],
    ["@toyama"],["＠toyama"],["a@b.jp"],
    "スケート",[123],null,
  ]) assert.ok((await call({...batch,items:[{...item,keywords}]})).isError);
  assert.equal(objects.size,countBefore);
});

test("hour rules survive HTTP intake, retries and split batches with independent evidence",async t=>{
  const {objects,call,url}=await open(t);
  const event=hoursSample.items[0];
  const first=await call(hoursSample);
  assert.equal(read(first).result,"saved");
  assert.equal(read(await call(hoursSample)).result,"duplicate");
  assert.deepEqual([...objects.values()][0].items[0].hourRules,event.hourRules);
  const items=Array.from({length:100},(_,i)=>({...event,name:"合成"+i,hourRules:event.hourRules.slice(0,1)}));
  assert.equal(read(await call({...hoursSample,items})).count,100);
  assert.ok((await call({...hoursSample,items:[...items,event]})).isError);
  const body=JSON.stringify({...hoursSample,items:Array(100).fill(event)});
  const send=body=>fetch(url,{method:"POST",headers,body});
  const padded=body+" ".repeat(262144-Buffer.byteLength(body));
  assert.notEqual((await send(padded)).status,413);
  assert.equal((await send(padded+" ")).status,413);
  assert.equal(objects.size,2);
});

test("invalid time rules require correction before saving",async t=>{
  const {objects,call}=await open(t);
  const event=hoursSample.items[0], r=event.hourRules[0], s=r.result.slots[0];
  for (const patch of [
    {source:undefined},{source:{url:r.source.url}},{source:{...r.source,fetchedAt:"2999-01-01T00:00:00Z"}},
    {source:{...r.source,url:"javascript:void(0)"}},
    {condition:{kind:"date",date:"2027-01-12"}},
    {condition:{kind:"range",startDate:"2027-01-02",endDate:"2027-01-01"}},
    {result:{status:"closed",slots:[s]}},{result:{status:"open",slots:[]}},
    ...[[s,s],[{...s,start:"25:00"}],[{...s,end:"01:00"}]].map(slots=>({result:{status:"open",slots}}))
  ]) {
    const response=await call({...hoursSample,items:[{...event,hourRules:[{...r,...patch}]}]});
    assert.ok(response.isError, JSON.stringify(patch));
  }
  assert.ok((await call({...hoursSample,items:[{...event,hourRules:[r,r]}]})).isError);
  assert.equal(objects.size,0);
});

test("programme supports last_entry/exit and optional evidence while rejecting invalid provenance",async t=>{
  const {client,objects,call}=await open(t);
  const schema=JSON.stringify((await client.listTools()).tools.find(x=>x.name==="save_event_candidates").inputSchema);
  assert.match(schema,/"last_entry"/);
  assert.match(schema,/"exit"/);
  assert.match(schema,/"evidence"/);

  const legacy=[{name:"受付",kind:"registration",start_at:"2001-02-10T09:30:00+09:00"}];
  assert.equal(read(await call(withItem({programme:legacy}))).result,"saved");
  const savedLegacy=[...objects.values()][0].items[0].programme;
  assert.deepEqual(savedLegacy,legacy);
  assert.equal("evidence" in savedLegacy[0],false);

  const ev={
    source_kind:"organizer",source_url:"https://example.org/demo",
    published_at:"2001-01-01T10:00:00+09:00",observed_at:"2001-02-09T19:00:00+09:00",
  };
  const rich=[
    ...legacy,
    {name:"最終入場",kind:"last_entry",venue:example.venue,start_at:"2001-02-10T15:30:00+09:00",evidence:{...ev,published_at:null}},
    {name:"退場開始",kind:"exit",venue:example.venue,start_at:"2001-02-10T16:00:00+09:00",evidence:ev},
  ];
  assert.equal(read(await call(withItem({programme:rich}))).result,"saved");
  assert.equal(read(await call(withItem({programme:rich}))).result,"duplicate");
  assert.deepEqual([...objects.values()][1].items[0].programme,rich);

  const countBefore=objects.size;
  const base={name:"最終入場",kind:"last_entry",venue:example.venue,start_at:"2001-02-10T15:30:00+09:00"};
  for (const kind of ["last_entry","exit"]) {
    assert.ok((await call(withItem({programme:[{...base,kind}]}))).isError);
    assert.ok((await call(withItem({programme:[{...base,kind,venue:undefined,evidence:ev}]}))).isError);
  }
  const invalidEvidences=[
    {...ev,observed_at:"2099-01-01T00:00:00Z"},
    {...ev,published_at:null,observed_at:"2099-01-01T00:00:00Z"},
    {...ev,published_at:"2001-02-09T19:01:00+09:00"},
    {...ev,published_at:"2099-01-01T00:00:00Z"},
    {source_kind:ev.source_kind,published_at:ev.published_at,observed_at:ev.observed_at},
    {source_url:ev.source_url,published_at:ev.published_at,observed_at:ev.observed_at},
    {source_url:ev.source_url,source_kind:ev.source_kind,observed_at:ev.observed_at},
    {source_url:ev.source_url,source_kind:ev.source_kind,published_at:ev.published_at},
    {},
    null,
    {...ev,source_url:""},
    {...ev,source_url:"file:///secret"},
    {...ev,source_kind:"blog"},
    {...ev,published_at:"2001-01-01T10:00:00"},
    {...ev,observed_at:"2001-02-09T19:00:00"},
    {...ev,extra:"unexpected"},
  ];
  for (const bad of invalidEvidences)
    assert.ok((await call(withItem({programme:[{...base,evidence:bad}]}))).isError,JSON.stringify(bad));
  assert.ok((await call(withItem({programme:[{...base,kind:"unknown"}]}))).isError);
  assert.equal(objects.size,countBefore);
});
