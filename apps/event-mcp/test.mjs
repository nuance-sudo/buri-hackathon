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
  assert.ok([...objects.values()].every(x=>x.verification==="pending" && Date.parse(x.fetched_at)));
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
  for(const change of [{run_id:"../test"},{status:"failed"},{items:Array(51).fill(item)},{verification:"verified"}])
    assert.ok((await call({...batch,...change})).isError);
  assert.equal(objects.size,0);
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
