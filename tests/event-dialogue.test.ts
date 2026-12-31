import {it,expect} from "vitest";
import {collect} from "../src/events/intake.js";
import {followEvent,knownVenue,searchTopic,selectHit,type Topic} from "../apps/web/src/conversation/event-dialogue.js";
import {opening,overlap,searchEvents} from "../apps/web/src/conversation/event-query.js";
import type {Schedule} from "../apps/web/src/conversation/map-events.js";

const day="2026-12-29";
const calendar={today:"2026-12-30",latest:day,observed:new Set([day]),predicted:new Set<string>()};
const item={name:"エコリンク",venue:"グランドプラザ",date:"2026-12-20",end_date:"2027-01-10",
  event_status:"scheduled",source_url:"https://example.org",start_at:"2026-12-20T10:00:00+09:00",end_at:"2027-01-10T20:00:00+09:00"};
const rows=collect([{run_id:"20261230-manual",discovered_by:"grok-web",status:"success",items:[
  item,{...item,name:"別の催し",venue:"富山市民プラザ"}]}]).rows;
function search(feed:Schedule){
  const q="昨日の総曲輪って何かあった？";
  return searchTopic(q,searchEvents(q,feed,calendar,day,false).hits,day,feed);
}
const next=(q:string,t?:Topic)=>followEvent(q,t,undefined,rows,calendar,day)!;
const single=search(rows.filter(r=>r.item.name===item.name));
const multiple=search(rows);
it.each([single,multiple])("retains district regardless of hit count",t=>{
  const result=next("そのへんの人通りは普段より多かった？",t);
  expect(result).toMatchObject({scope:{region:"2"},day,comparison:"usual",from:5,to:23});
  expect(result.scope.venue).toBeUndefined();
});
it("asks for the event only when the requested reference is ambiguous",()=>{
  expect(multiple.hits).toHaveLength(2);
  const ask=next("それは何時から？",multiple);
  expect(ask.hits).toHaveLength(2);
  const chosen=selectHit(ask,ask.hits[0]);
  expect(next("29日は？",chosen)).toMatchObject({action:"opening",scope:chosen.scope});
  const same={...multiple,hits:[single.hits[0],single.hits[0]]};
  expect(next("その会場の近くの人通りは？",same).scope.venue).toBe(item.venue);
});
it("re-resolves a pending venue choice after correction and removal",()=>{
  const pending=next("その会場の近くを前週と比較",multiple);
  expect(pending.comparison).toBe("week");
  const corrected=next("30日にして、比較はやめて",pending);
  expect(corrected.comparison).toBeUndefined();
  expect(corrected.hits.map(h=>h.day)).toEqual(["2026-12-30","2026-12-30"]);
});
it("distinguishes a season from a daily interval and uses local time",()=>{
  const d=single.hits[0].detail;
  expect(opening(d,day)).toBeUndefined();
  expect(overlap(d,day,10)).toBeUndefined();
  const one={...d,start:day,end:day,startAt:day+"T01:30:00Z",endAt:day+"T12:00:00+09:00"};
  expect(opening(one,day)).toBe("10:30");
  expect(overlap(one,day,10)).toBe(true);
  expect(overlap(one,day,12)).toBe(false);
});
it("keeps the event when an out-of-range date is requested",()=>{
  const chosen=selectHit(single,single.hits[0]);
  expect(next("12月19日のその会場の近くは？",chosen).issue).toMatch(/開催情報/);
});
it("uses the venue catalogue and rejects an approximate area",()=>{
  const hit=single.hits[0];
  expect(knownVenue(hit)).toBe(true);
  expect(knownVenue({...hit,detail:{...hit.detail,venue:"総曲輪"}})).toBe(false);
  expect(knownVenue({...hit,center:[137.2,36.7]})).toBe(false);
});
it("holds the analysis until a day is specified for a long event",()=>{
  const pending=next("エコリンクの近くはいつ人通りが多かった？");
  expect(pending.issue).toMatch(/対象日/);
  expect(next("29日は？",pending)).toMatchObject({action:"peak",day});
});
it("does not turn attendance or causality into passage counts",()=>{
  for (const q of ["そのイベントの来場者数は？","エコリンクの影響？"])
    expect(next(q,single).issue).toMatch(/特定できません/);
});
it("does not convert the district to a venue when another feed item uses its name",()=>{
  const extended=[...rows,{...rows[0],labels:["総曲輪"],item:{...item,venue:"総曲輪"}}] as Schedule;
  expect(search(extended).scope.venue).toBeUndefined();
});
