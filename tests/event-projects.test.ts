import { expect, it, vi } from "vitest";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { candidates, applyJudgments } from "../src/events/matching.js";
import { shadow } from "../src/events/shadow.js";
import { mapData } from "../src/events/processor.js";
import { receipt } from "../src/events/receipt.js";

const item={name:"富山駅イルミネーション",date:"2027-01-01",venue:"富山駅北口広場",
  event_status:"scheduled",source_url:"https://example.org/announcements/1"};
const south="富山駅南口広場";
const file=(...items:unknown[])=>receipt.parse({version:2,run_id:"sample",status:"success",discovered_by:"grok-web",items});
const feed=(...items:unknown[])=>mapData([file(...items)]).data.rows;
const venues=[{name:item.venue,source_url:"https://example.org/north"},{name:south,source_url:"https://example.org/south"}];

it("splits explicit venues before cancellation, retaining each venue's geography and sources",()=>{
  const source=file({...item,venues});
  const rows=mapData([source]).data.rows;
  expect(rows).toHaveLength(2);
  expect(rows[0].eventId).toBe(rows[1].eventId);
  expect(rows[0].occurrenceId).not.toBe(rows[1].occurrenceId);
  expect(rows[0].rings).not.toEqual(rows[1].rings);
  expect(rows.map(r=>r.sources)).toEqual(venues.map(v=>[item.source_url,v.source_url]));
  expect([...candidates(rows)]).toEqual([]);
  const after=mapData([file({...item,event_status:"cancelled"}),source]).data.rows;
  expect(after).toEqual([rows[1]]);
  expect(source.items[0].venues).toHaveLength(2);
});
it("keeps performances distinct and does not copy sports terms between events",()=>{
  const concert={...item,name:"エコリンク",category:"sports",keywords:["スケート","ｽｹｰﾄ","エコリンク"]};
  const rows=feed({...concert,start_at:"2027-01-01T10:00:00+09:00"},
    {...concert,start_at:"2027-01-01T15:00:00+09:00"},{...concert,name:"駅伝",keywords:[]},item);
  expect(rows[0].eventId).toBe(rows[1].eventId);
  expect(new Set(rows.map(r=>r.occurrenceId)).size).toBe(4);
  expect(rows.map(r=>r.keywords)).toEqual([["スケート"],["スケート"],[],undefined]);
  for (const keywords of [Array(9).fill("a"),["a".repeat(25)],["https://example.org"]])
    expect(()=>file({...item,keywords})).toThrow();
});
it("only applies confirmed aliases and venue groups, without mutating the shadow feed",()=>{
  const short={...item,venue:"マリエとやま",name:"蟹フェア"};
  const long={...short,name:"マリエとやまFOO＆HŌŌ 蟹フェア"};
  const rows=feed({...short,category:"food",conditions:{admission:"free"}},long);
  const [pair]=candidates(rows);
  expect([...candidates(rows.slice().reverse())][0].key).toBe(pair.key);
  expect(applyJudgments(rows,[{key:pair.key,result:"same"}])).toMatchObject([{item:{name:long.name,category:"food",conditions:{admission:"free"}},aliases:["蟹フェア"]}]);
  expect(rows[0].item.name).toBe(short.name);
  expect([...candidates(feed(short,{...long,date:"2027-02-01"}))]).toHaveLength(0);
  const multi=feed(item,{...item,venue:south,source_url:"https://example.net/south"});
  const [p]=candidates(multi);
  const merged=applyJudgments(multi,[{key:p.key,result:"same_multi_venue"}]);
  expect(merged[0].eventId).toBe(merged[1].eventId);
  expect(merged.map(r=>r.sources)).toEqual(multi.map(r=>r.sources));
  for (const result of ["different","related","uncertain","failed","same"] as const)
    expect(applyJudgments(multi,[{key:p.key,result}])).toEqual(multi);
});
it("blocks transitive merges across conflicting shops and ignores generic overlap",()=>{
  const shops=["A","B","C"].map(s=>({...item,venue:"マルート",name:s+"店 期間限定ショップ"}));
  const rows=feed(...shops);
  expect(applyJudgments(rows,[...candidates(rows)].map(({key},i)=>({key,result:i===1?"different":"same"})))).toEqual(rows);
  expect([...candidates(feed(shops[0],{...shops[1],source_url:"https://example.net/b"}))]).toHaveLength(0);
});
it("reserves once, reuses decisions across order changes and stops on provider failure",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"event-decisions-"));
  try {
    const rows=feed(item,{...item,venue:south},{...item,venue:"マルート"});
    const decide=vi.fn().mockResolvedValueOnce({answers:[{name:"relation",type:"choice",choice:"uncertain"}]})
      .mockRejectedValue(Error("HTTP 429"));
    const run=(limit:number)=>shadow(candidates(rows),dir,limit,decide,AbortSignal.timeout(2000));
    expect(await run(3)).toMatchObject({attempts:2,failed:1,skipped:1});
    rows.reverse();
    expect(await run(0)).toMatchObject({attempts:0,cached:1,skipped:2});
    expect(decide).toHaveBeenCalledTimes(2);
  } finally { await rm(dir,{recursive:true}); }
});
it("retains the primary venue, handles a revised venue list and withdraws a collective notice",()=>{
  expect(feed({...item,venues:venues.slice(1)}).map(r=>r.item.venue)).toEqual([item.venue,south]);
  const all={...item,venue:"富山駅"};
  const original=file({...all,venues});
  const more=file({...all,venues:[...venues,{name:"環水公園"}]});
  const rows=mapData([more,original]).data.rows;
  expect(rows).toHaveLength(3);
  expect(new Set(rows.map(r=>r.eventId)).size).toBe(1);
  expect(mapData([file({...all,event_status:"cancelled"}),original]).data.rows).toEqual([]);
});
it("keeps separately announced main performances, excluding doors and breaks",()=>{
  const programme=["doors","main","break","main"].map((kind,i)=>({kind,start_at:"2027-01-01T"+(10+i)+":00:00+09:00"}));
  const rows=feed({...item,programme});
  expect(rows.map(r=>r.item.start_at)).toEqual([programme[1].start_at,programme[3].start_at]);
  expect(rows[0].eventId).toBe(rows[1].eventId);
});
it("does not lose a large primary venue or reuse its coordinates for another location",()=>{
  const rows=feed({...item,venue:"城址公園",venues:[venues[1]]});
  expect(rows.map(r=>r.item.venue)).toEqual(["城址公園",south]);
  expect(rows[0].rings).not.toEqual(rows[1].rings);
});
it("reserves a pair once across simultaneous jobs and invalidates the key on a source change",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"event-decisions-"));
  try {
    const rows=feed(item,{...item,venue:south});
    const decide=vi.fn().mockResolvedValue({answers:[{name:"relation",type:"choice",choice:"same_multi_venue"}]});
    const run=()=>shadow(candidates(rows),dir,1,decide,AbortSignal.timeout(5000));
    await Promise.all([run(),run()]);
    expect(decide).toHaveBeenCalledTimes(1);
    expect(await run()).toMatchObject({cached:1,attempts:0});
    rows[0].sources=["https://example.org/revised"];
    expect(await run()).toMatchObject({cached:0,attempts:1});
  } finally {await rm(dir,{recursive:true});}
});
it("reuses the deployed package alone in a fresh cache without new requests",async()=>{
  const dir=await mkdtemp(join(tmpdir(),"event-restored-"));
  try {
    const rows=feed(item,{...item,venue:south});
    const [pair]=candidates(rows);
    const decisions=[{key:pair.key,result:"same_multi_venue"}];
    await writeFile(join(dir,"event-decisions.json"),JSON.stringify(decisions));
    const decide=vi.fn();
    const report=await shadow(candidates(rows),dir,1,decide,AbortSignal.timeout(5000));
    expect(report).toMatchObject({cached:1,attempts:0,judgments:decisions});
    expect(decide).not.toHaveBeenCalled();
  } finally {await rm(dir,{recursive:true});}
});
