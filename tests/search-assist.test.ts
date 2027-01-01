import {expect,it} from "vitest";
import {buildSearchIndex, hasSearchableTerms, reconcileEventSelection, searchAssist} from "../apps/web/src/conversation/search-assist.js";
import {dayAreas,mapFeed,type Schedule} from "../apps/web/src/conversation/map-events.js";
import {groupHits,selectHit,venuePair} from "../apps/web/src/conversation/event-dialogue.js";
import {eventIntent,searchEvents} from "../apps/web/src/conversation/event-query.js";
import type {Location} from "../src/contracts/models.js";

const today="2026-12-29";
const calendar={today,latest:today,observed:new Set([today]),predicted:new Set<string>()};
function row(name:string,venue:string,hour=10):Schedule[number] {
  return {item:{name,venue,date:today,start_at:today+"T"+hour+":00:00+09:00",category:"sports"},
    rings:[[[137,36],[137.1,36],[137,36.1],[137,36]]],labels:[venue],sources:new Set()};
}
const rows=[row("エコリンク","広場"),row("エコリンク","広場",16),row("エコリンク","北口"),
  row("切り紙体験","駅の南口"),row("冬の大会","公園")];
const index=buildSearchIndex(rows,[]);
const search=(text:string)=>searchAssist(index,text,calendar,today);

it("keeps event-specific synonyms, slots and venues distinct",()=>{
  const hits=search("すけーと");
  expect(hits).toHaveLength(3);
  expect(new Set(hits.map(h=>h.id)).size).toBe(3);
  for (const hit of hits) {
    if (hit.kind!=="event") throw Error("Missing event");
    const pick=reconcileEventSelection(hit.event,rows,calendar,today,"すけーと");
    if (pick.status!=="selected") throw Error("Missing slot");
    expect(pick.topic.hits.map(h=>[h.detail.venue,h.detail.startAt]))
      .toEqual([[hit.event.item.venue,hit.event.item.start_at]]);
    expect(reconcileEventSelection(hit.event,rows.filter(r=>r!==hit.event),calendar,today,"すけーと").status)
      .toBe("missing");
  }
});
it("ignores noise, respects dates and caps the results",()=>{
  expect(search("切り紙の人通りを教えて")[0]?.title).toBe("切り紙体験");
  expect(search("銀河の旅")).toEqual([]);
  expect(search("の人通りを教えて")).toEqual([]);
  expect(search("12月28日 スケート")).toEqual([]);
  expect(search("スポーツ")).toHaveLength(4);
});

it("preserves new search fields and keeps missing keywords distinct from an empty list",()=>{
  const raw={...row("エコリンク","広場"),sources:[],eventId:"ice",occurrenceId:"ice-1",
    aliases:["冬のリンク"],keywords:["スケート"]};
  const parsed=mapFeed.parse({version:1,rows:[raw]});
  expect(parsed.rows[0]).toMatchObject(raw);
  const feed=parsed.rows.map(r=>({...r,sources:new Set(r.sources)}));
  const find=(keywords?:string[])=>searchAssist(buildSearchIndex([
    {...feed[0],keywords},row("冬の大会","公園")
  ],[]),"スケート",calendar,today).map(r=>r.title);
  expect(find(["スケート"])).toEqual(["エコリンク"]);
  expect(find([])).toEqual([]);
  expect(find()).toEqual(["エコリンク"]);
  expect(searchAssist(buildSearchIndex(feed,[]),"冬のリンク",calendar,today)[0].title).toBe("エコリンク");
});

const station:Schedule=["北口","南口"].map((side,i)=>{
  const venue="富山駅"+side+"広場";
  const latitude=36.702-i*0.002;
  return {...row("富山駅イルミネーション",venue),eventId:"lights",occurrenceId:side,
    rings:[[[137.213,latitude],[137.214,latitude],[137.214,latitude+0.001],[137.213,latitude]]],
    sources:new Set(["https://example.org/"+i]),keywords:["ライトアップ"]};
});

it("groups the two venues, narrows an explicit side and proposes two distinct cameras",()=>{
  const index=buildSearchIndex(station,[]);
  const candidates=searchAssist(index,"ライトアップ",calendar,today);
  expect(candidates).toHaveLength(1);
  const [candidate]=candidates;
  if (candidate.kind!=="event") throw Error("Missing event");
  const selected=reconcileEventSelection(candidate.event,station,calendar,today,"ライトアップ");
  if (selected.status!=="selected") throw Error("Missing topic");
  const hits=selected.topic.hits;
  expect(hits.map(h=>[h.detail.venue,h.detail.sources])).toEqual([
    ["富山駅北口広場",["https://example.org/0"]],["富山駅南口広場",["https://example.org/1"]]]);
  const sites=hits.map(({center:[longitude,latitude]},i)=>({locationId:String(i),longitude,latitude} as Location));
  expect(venuePair(hits,sites)).toEqual(sites);
  expect(venuePair(hits,sites.slice(0,1))).toBeUndefined();
  const q="北口のイルミネーション";
  expect(eventIntent(q,station,today)).toBe("search");
  const north=searchEvents(q,station,calendar,today,false).hits;
  expect(north.map(h=>h.detail.venue)).toEqual(["富山駅北口広場"]);
  expect(groupHits(searchEvents("富山駅イルミネーション",station,calendar,today,false).hits)).toHaveLength(1);
  const southOnly=station.slice(1);
  expect(searchEvents(q,southOnly,calendar,today,false).hits).toEqual([]);
  expect(searchAssist(buildSearchIndex(southOnly,[]),"北口のライトアップ",calendar,today)).toEqual([]);
  expect(reconcileEventSelection(southOnly[0],southOnly,calendar,today,"北口のライトアップ").status).toBe("missing");
  const onlyNorth=reconcileEventSelection(candidate.event,station,calendar,today,"北口のライトアップ");
  expect(onlyNorth).toMatchObject({status:"selected",topic:{hits:north}});
});

it("keeps separate events and individual performances at the same coordinates",()=>{
  const show={...station[0],eventId:"show",occurrenceId:"morning"};
  const afternoon={...show,item:{...show.item,start_at:today+"T16:00:00+09:00"},occurrenceId:"afternoon"};
  const other={...show,eventId:"other",occurrenceId:"other"};
  const feed=[show,afternoon,other];
  expect(dayAreas(feed,today)[0].summaries).toHaveLength(3);
  const groups=groupHits(searchEvents("富山駅イルミネーション",feed,calendar,today,false).hits);
  expect(groups.map(g=>g.length)).toEqual([2,1]);
  const result=reconcileEventSelection(show,feed,calendar,today,"ライトアップ");
  if (result.status!=="selected") throw Error("Missing topic");
  expect(selectHit(result.topic,result.topic.hits[1]).scope.occurrenceId).toBe("afternoon");
});

it("keeps next-day edits out of place search unless a name remains",()=>{
  expect(hasSearchableTerms("翌日")).toBe(false);
  expect(hasSearchableTerms("翌日の15時")).toBe(false);
  expect(hasSearchableTerms("翌日のエコリンク")).toBe(true);
});
