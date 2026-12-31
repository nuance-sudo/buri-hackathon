import {expect,it} from "vitest";
import {collect} from "../src/events/intake.js";
import {passageEvent,venueFor,eventIntent,searchEvents,overlap,hourlyDifference,summarizeDifference} from "../apps/web/src/conversation/event-query.js";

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
it("offers a choice only for the overlap and keeps ordinary UI corrections local to that route",()=>{
  expect(eventIntent("昨日の総曲輪、何かあった？",rows,today)).toBe("ambiguous");
  expect(eventIntent("イベントの影響で人通りが増えた？",rows,today)).toBe("ambiguous");
  expect(eventIntent("昨日何かイベントあった？",rows,today)).toBe("search");
  expect(eventIntent("イベントじゃなくてマルート前の人通り",rows,today)).toBeUndefined();
  expect(eventIntent("今の混雑はイベントの影響？",rows,today)).toBeUndefined();
  expect(eventIntent("富山駅から総曲輪まで何人歩いた？イベントの影響？",rows,today)).toBeUndefined();
  expect(find("今週末の総曲輪じゃなくて富山駅のイベント").map(h=>h.detail.name)).toEqual(["駅の催し"]);
  const collisions = rows.map(r=>({...r,item:{...r.item,name:"マルート前（春）"}}));
  expect(eventIntent("マルート前の昨日の夕方",collisions,today)).toBeUndefined();
});
it("resolves relative weekdays from a Monday-start calendar without touching the displayed day",()=>{
  const days=(q:string,t=today)=>searchEvents(q,rows,{...calendar,today:t}, "2026-12-15",false).dates;
  expect(days("先週の土曜のイベント")).toEqual(["2026-12-26"]);
  expect(days("今週の木曜日のイベント")).toEqual(["2026-12-31"]);
  expect(days("来週月曜のイベント")).toEqual(["2027-01-04"]);
  expect(days("先週末のイベント")).toEqual(["2026-12-26","2026-12-27"]);
  // Sunday belongs to the week that started on the previous Monday.
  expect(days("今週の月曜のイベント","2026-12-27")).toEqual(["2026-12-21"]);
  expect(days("先週の土曜のイベント","2026-12-27")).toEqual(["2026-12-19"]);
  expect(days("来週の日曜のイベント","2026-12-27")).toEqual(["2027-01-03"]);
  // Explicit dates win; a bare weekday needs confirmation.
  expect(days("2026年12月31日の先週の土曜のイベント")).toEqual(["2026-12-31"]);
  expect(days("土曜のイベント")).toEqual([undefined]);
  expect(days("今週末の1月2日のイベント")).toHaveLength(1);
  expect(searchEvents("先週の土曜はなんであんなに混雑してたの",rows,calendar,today,true).dates).toEqual(["2026-12-26"]);
  expect(eventIntent("先週の土曜はなんであんなに混雑してたの",rows,today)).toBe("why");
});
it("handles timezone, half-open bounds and unknown times",()=>{
  const d={...find("冬のマルシェ")[0].detail,startAt:"2027-01-02T01:30:00Z",endAt:"2027-01-02T12:00:00+09:00"};
  expect([9,10,11,12].map(h=>overlap(d,item.date,h))).toEqual([false,true,true,false]);
  expect(overlap({...d,endAt:undefined},item.date,11)).toBeUndefined();
});
it("does not use missing measurements as zero",()=>{
  const diff=hourlyDifference(today,[9,10,11],(d,h)=>d===today?100:h===9?0:h===10?null:150);
  expect(diff.map(v=>v.delta)).toEqual([100,null,-50]);
  expect(summarizeDifference(diff,"人が少ないのはなぜ")).toMatchObject({
    actual:200,average:150,delta:50,top:{hour:11,delta:-50}});
  expect(summarizeDifference(diff.slice(0,1),"減った理由")).toMatchObject({percent:null,top:undefined});
  expect(summarizeDifference(diff.slice(1,2),"何があった？").complete).toHaveLength(0);
});
it("detects the largest change in either direction for an open question",()=>{
  const diff=hourlyDifference(today,[9,10],(d,h)=>d!==today?100:h===9?105:55);
  expect(summarizeDifference(diff,"何かあった？")).toMatchObject({
    actual:160,average:200,delta:-40,percent:-20,top:{hour:10,delta:-45}});
  expect(summarizeDifference(diff,"増えた理由").top.hour).toBe(9);
});

it("uses a resolved entity without rewriting the date or widening a venue search",()=>{
  const focus={kind:"venue" as const,name:"グランドプラザ"};
  const byVenue=searchEvents("ぐらんどぷらざのイベント",rows,calendar,today,false,undefined,focus);
  expect(byVenue.hits.map(h=>h.detail.name)).toEqual([item.name]);
  const event={kind:"event" as const,name:item.name};
  expect(searchEvents("マルシェはいつ？",rows,calendar,today,false,undefined,event).hits[0].day).toBe(item.date);
  expect(searchEvents("今日のマルシェ",rows,calendar,today,false,undefined,event).hits).toEqual([]);
});

it("resolves the published edition and avoids choosing between ambiguous short titles",()=>{
  expect(passageEvent("去年の山王まつり",rows,today)?.dates[0]).toBe("2025-05-31");
  expect(passageEvent("2024年の山王まつり",rows,today)).toBeUndefined();
  const exhibitions=rows.map((r,i)=>({...r,item:{...r.item,name:"企画展 春の美術展 会場"+i}}));
  expect(passageEvent("春の美術展",exhibitions,today)).toBeUndefined();
  expect(passageEvent("春の美術展",exhibitions.slice(0,1),today)?.dates).toEqual([item.date]);
  expect(venueFor("グランドプラザのイベント",rows)?.name).toBe(item.venue);
  expect(venueFor("富山駅とグランドプラザのイベント",rows)).toBeUndefined();
});

it("finds an exhibition by its short title and offers the latest measured day within the period",()=>{
  const show={...item,name:"画家：色の世界",category:"exhibition",date:"2026-11-29",end_date:"2027-01-22"};
  const feed=rows.map(r=>({...r,item:show})).slice(0,1);
  const q="画家展のとき人通りは？";
  const measured={...calendar,observed:new Set(["2026-12-22","2026-12-29"])};
  expect(eventIntent(q,feed,today)).toBe("search");
  expect(searchEvents(q,feed,measured,today,false).hits).toMatchObject([
    {day:"2026-12-29",detail:{name:show.name,venue:show.venue,start:show.date,end:show.end_date}},
  ]);
  expect(searchEvents("12月22日の"+q,feed,measured,today,false).hits[0].day).toBe("2026-12-22");
  expect(searchEvents("11月28日の"+q,feed,measured,today,false).hits).toHaveLength(0);
  const other={...feed[0],item:{...show,name:"画家：光の世界"}};
  expect(searchEvents(q,[...feed,other],measured,today,false).hits).toHaveLength(2);
  expect(eventIntent(q,[{...feed[0],item:{...show,category:"festival"}}],today)).toBeUndefined();
});

it("keeps the same venue for colloquial and explicit questions",()=>{
  const fixture=collect([{run_id:"20261230-manual",discovered_by:"grok-web",status:"success",items:[
    {...item,name:"駅の催し",venue:"富山駅",date:"2026-12-29"},
    {...item,name:"エコリンク",date:"2026-12-20",end_date:"2027-01-10"}]}]).rows;
  for(const q of ["12月29日、グランドプラザでは何かやってた？","12月29日のグランドプラザのイベント"]){
    expect(searchEvents(q,fixture,calendar,today,false,undefined,venueFor(q,fixture)).hits.map(h=>h.detail.name))
      .toEqual(["エコリンク"]);
  }
});
