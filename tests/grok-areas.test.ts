import { expect, it } from "vitest";
import { collect } from "../src/events/intake.js";
const run = "20261230-manual";
const item = {name:"試験 A", venue:"グランドプラザ",date:"2027-01-05",event_status:"scheduled",source_url:"https://example.org"};
const batch = {run_id:run,discovered_by:"grok-x",status:"success",items:[item]};
it("combines source evidence but keeps separate performances and unknown venues",()=>{
  const web = {...batch,discovered_by:"grok-web",items:[
    {...item,name:"試験Ａ",source_url:"https://example.org/1"},
    {...item,start_at:"2027-01-05T09:00:00+09:00"},
    {...item,start_at:"2027-01-05T11:00:00+09:00"}, {...item,venue:"不明"}]};
  const {rows,totals}=collect([batch,batch,web]);
  expect(totals).toMatchObject({x:1,web:4,merged:1});
  expect(rows.map(r=>r.rings.length)).toEqual([1,1,1,0]);
  expect(rows[0].sources.size).toBe(2);
});
it("rejects unrelated runs and omits invalid dates, cancellations and postponements",()=>{
  expect(()=>collect([{...batch,run_id:"test-x"}])).toThrow();
  expect(collect([{...batch,items:[{...item,date:"2026-02-30"},{...item,event_status:"cancelled"},
    {...item,event_status:"postponed"}]}]).totals.skipped).toBe(3);
});
it("keeps multiple venues and a wide festival footprint",()=>{
  const {rows}=collect([{...batch,items:[{...item,venues:[{name:"城址公園"},{name:"環水公園"}]},
    {...item,name:"山王祭り"}]}]);
  expect(rows[0].rings.length).toBe(2);
  expect(rows[1].rings[0].length).toBe(7);
});

it("uses a unique show time from either source and splits station squares",()=>{
  const dated={...item,venue:"富山駅南口広場",start_at:"2027-01-05T17:00:00+09:00",
    venues:[{name:"富山駅南口広場"},{name:"富山駅北口広場"}]};
  const x={...batch,items:[{...dated,start_at:undefined}]};
  const web={...batch,discovered_by:"grok-web",items:[dated]};
  for(const pair of [[x,web],[web,x]]){
    const {rows}=collect(pair);
    expect(rows).toHaveLength(1);
    expect(rows[0].item.start_at).toBe(dated.start_at);
    expect(rows[0].rings).toHaveLength(2);
  }
});
