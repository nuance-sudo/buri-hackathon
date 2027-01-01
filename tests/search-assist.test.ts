import {expect,it} from "vitest";
import {buildSearchIndex, reconcileEventSelection, searchAssist} from "../apps/web/src/conversation/search-assist.js";
import type {Schedule} from "../apps/web/src/conversation/map-events.js";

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
