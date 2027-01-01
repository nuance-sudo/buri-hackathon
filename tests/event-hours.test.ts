import {readFileSync} from "node:fs";
import {expect, it} from "vitest";
import {receipt} from "../src/events/receipt.js";
import {mapData} from "../src/events/processor.js";
import {candidates} from "../src/events/matching.js";

const sample = JSON.parse(readFileSync("apps/event-mcp/sample-hours.json","utf8"));
const file = (...items:unknown[]) => receipt.parse({...sample,version:2,run_id:"synthetic",items});
const event = file(...sample.items).items[0];
const r = event.hourRules![0];

it("retains all five sourced rules without changing public v1 or inferring legacy hours",()=>{
  const legacy = {...event,hourRules:undefined,start_at:"2026-12-12T10:00:00+09:00",end_at:"2027-01-11T19:00:00+09:00"};
  const old = mapData([file(legacy)]);
  expect(old.hours).toEqual([]);
  const current = mapData([file({...legacy,hourRules:event.hourRules})]);
  expect(current.data).toEqual(old.data);
  expect(current.hours).toHaveLength(1);
  const [hours] = current.hours;
  expect(hours.occurrenceId).toBe(old.data.rows[0].occurrenceId);
  expect(hours.period).toEqual({startDate:"2026-12-12",endDate:"2027-01-11"});
  expect(hours.hourRules.sort((a,b)=>a.id.localeCompare(b.id))).toEqual(sample.items[0].hourRules);
  expect(hours.hourRules.slice(0,3)).toMatchObject([
    {condition:{date:"2026-12-31"},result:{slots:[{start:"10:00",end:"17:00"}]}},
    {condition:{date:"2027-01-01"},result:{slots:[{start:"10:00",end:"17:00"}]}},
    {condition:{startDate:"2026-12-25",endDate:"2027-01-07"},result:{slots:[{start:"10:00",end:"19:00"}]}},
  ]);
});

it("keeps conflicting evidence across exact and reviewed merges, with unique IDs",()=>{
  const closed = {...event,hourRules:[{...r,result:{status:"closed"}}]};
  const unknown = {...event,name:"富山エコリンク",hourRules:[{...r,result:{status:"unknown"}}]};
  const input = file({...event,hourRules:[r]},closed,closed,unknown);
  const [pair] = candidates(mapData([input]).data.rows);
  const {hours} = mapData([input],[{key:pair.key,result:"same"}]);
  expect(hours).toHaveLength(1);
  const rules = hours[0].hourRules;
  expect(rules.map(rule=>rule.result.status).sort()).toEqual(["closed","open","unknown"]);
  expect(new Set(rules.map(rule=>rule.id)).size).toBe(3);
});

it("routes only uniquely targeted evidence to a venue and performance",()=>{
  const venue="富山駅北口広場", south="富山駅南口広場";
  const morning="2026-12-31T10:00:00+09:00", evening="2026-12-31T17:00:00+09:00";
  const input=file({...event,venue:"富山駅",venues:[{name:venue},{name:south}],
    programme:[{kind:"main",venue,start_at:morning},{kind:"main",venue,start_at:evening}],
    hourRules:[r,{...r,id:"unlocated",performanceStart:morning},{...r,id:"ambiguous",venue},{...r,id:"early",venue,performanceStart:morning},
      {...r,id:"south",venue:south}]});
  const {hours,data}=mapData([input]);
  expect(input.items[0].hourRules).toHaveLength(5);
  expect(data.rows).toHaveLength(3);
  expect(hours).toHaveLength(2);
  for (const row of data.rows) {
    const rules = hours.find(h=>h.occurrenceId===row.occurrenceId)?.hourRules;
    const expected = row.item.venue === south ? ["south"] : row.item.start_at === morning ? ["early"] : [];
    expect(rules?.map(rule=>rule.id) ?? []).toEqual(expected);
  }
});

it("keeps separate sessions and explicit next-day ends; rejects malformed receipts",()=>{
  const slots=[{start:"11:00",end:"13:00",endDayOffset:0},{start:"22:00",end:"02:00",endDayOffset:1}];
  const rule={...r,result:{status:"open",slots}};
  const input=file({...event,hourRules:[rule]});
  expect(mapData([input]).hours[0].hourRules).toEqual([rule]);
  for (const broken of [{source:undefined},{result:{status:"open",slots:[slots[0],slots[0]]}},
    {condition:{kind:"date",date:"2026-02-30"}}]) {
    expect(()=>file({...event,hourRules:[{...rule,...broken}]})).toThrow();
  }
});
