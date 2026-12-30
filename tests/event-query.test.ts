import {expect,it} from "vitest";
import {collect} from "../src/events/intake.js";
import {eventIntent,searchEvents,overlap,hourlyDifference} from "../apps/web/src/conversation/event-query.js";

const today="2026-12-30";
const calendar={today,latest:today,observed:new Set<string>(),predicted:new Set<string>()};
const item={name:"冬のマルシェ（第1回）",venue:"グランドプラザ",date:"2027-01-02",
  event_status:"scheduled",source_url:"https://example.org"};
const rows=collect([{run_id:"20261230-manual",discovered_by:"grok-web",status:"success",items:[
  item,{...item,name:"駅の催し",venue:"富山駅"}]}]).rows;
const find=(q:string)=>searchEvents(q,rows,calendar,today,false).hits;
it("finds a weekend across new year without requiring counts",()=>{
  expect(find("今週末のイベント")).toHaveLength(2);
  expect(find("今週末、総曲輪で何かある？").map(h=>h.detail.name)).toEqual([item.name]);
  expect(find("今週末の富山駅")).toHaveLength(1);
});
it("uses the feed for short names and respects explicit dates",()=>{
  expect(eventIntent("冬のマルシェはどこ？",rows,today)).toBe("search");
  expect(find("冬のマルシェはどこ？")[0].day).toBe(item.date);
  expect(find("今日の冬のマルシェ")).toHaveLength(0);
  expect(find("２０２７年１月２日のイベント")).toHaveLength(2);
});
it("leaves historical analysis on its existing route",()=>{
  expect(eventIntent("山王まつりの総曲輪の人通りは？",rows,today)).toBeUndefined();
  expect(eventIntent("前週と比較して",rows,today)).toBeUndefined();
  expect(eventIntent("昨日なんでこんなに人多かったの？",rows,today)).toBe("why");
  expect(eventIntent("今日のイベントの参加者数は？",rows,today)).toBeUndefined();
});
it("handles timezone, half-open bounds and unknown times",()=>{
  const d={...find("冬のマルシェ")[0].detail,startAt:"2027-01-02T01:30:00Z",endAt:"2027-01-02T12:00:00+09:00"};
  expect([9,10,11,12].map(h=>overlap(d,item.date,h))).toEqual([false,true,true,false]);
  expect(overlap({...d,endAt:undefined},item.date,11)).toBeUndefined();
});
it("does not use missing measurements as zero",()=>{
  const diff=hourlyDifference(today,[9,10,11],(d,h)=>d===today?100:h===9?0:h===10?null:150);
  expect(diff.map(v=>v.delta)).toEqual([100,null,-50]);
});
