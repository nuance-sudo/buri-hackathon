/// <reference types="vite/client" />
import { comparisonDay, selectedDays, dateRange } from "../apps/web/src/conversation/assist-calendar.js";
import { expect, it, vi } from "vitest";
import { readTools } from "../apps/web/src/conversation/read-tools.js";
import { compareValues } from "../src/conversation/operations.js";
import { suggest } from "../src/conversation/assist.js";
import { continuePhrase, interpretDraft, needsLayout } from "../apps/web/src/conversation/assist-draft.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
// @ts-expect-error Synthetic fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const data: DemoData = fixture();
const plan = initialSelection(data.sites,data.calendar.latest);
const draft = (text:string) => interpretDraft(text,plan,data.sites,data.calendar);
const ids = (text:string) => draft(text).groups.map(group => group.map(s => s.locationId));

it("keeps broad place names open without borrowing either default pin", () => {
  expect(ids("マルート前と駅の北側を比較したい")).toEqual([["09"],["04","03","05"]]);
  expect(ids("富山駅北口・中央とマルート前")).toEqual([["04"],["09"]]);
  expect(ids("駅前の北口の人通り")).toEqual([["04","03","05"]]);
  expect(ids("まるーとと")).toEqual([["09"]]);
  expect(draft("マルート前と").card).toBe("compare");
  expect(ids("知らない場所")).toEqual([]);
  expect(draft("マルート前とマリエとフェリオ").issue).toBeTruthy();
});
it("keeps a pending comparison only while a second place is being entered", () => {
  for (const input of ["マルート前と", "マルート前と北", "マルート前と北口", "北口・東と、"]) {
    expect(draft(input).card).toBe("compare");
  }
  expect(draft("マルート前").card).toBe("single");
  expect(draft("まるーと").card).toBe("single");
  expect(draft("マルート前の人通りをもっと詳しく").card).toBe("single");
});
it("offers controls for ambiguity and leaves out unsupported filters", () => {
  expect(draft("若い人が多い場所")).toMatchObject({card:"rank", askAge:true});
  expect(draft("総曲輪の若い人の人通り")).toMatchObject({askAge:true,plan:{age:null}});
  expect(draft("20代から30代の女性")).toMatchObject({askAge:true,plan:{age:null}});
  expect(draft("午後にピークは？")).toMatchObject({askTime:true,card:"peak"});
  expect(draft("ハロウィンの富山駅前").issue).toBeTruthy();
  expect(draft("富山駅の乗車人数").issue).toBeTruthy();
  expect(draft("６月６日 ３０代の１３時").plan).toMatchObject({date:"2026-06-06",age:3,hour:13});
  expect(draft("12時から15時までの合計").plan).toMatchObject({from:12,to:14,metric:"sum"});
  expect(draft("マルート前を予測").plan.forecast).toBe(true);
});
it("requests only a card and two optional cameras with no history", async () => {
  const body = { assist:true,phase:"submit",text:"駅の向こうと比べたい" };
  const decide = vi.fn(async () => ({card:{choice:"compare"},first:{choice:"04"},second:{choice:"none"}}));
  await expect(suggest({...body,history:[]},decide)).rejects.toThrow();
  await expect(suggest({...body,phase:"preview"},decide)).rejects.toThrow();
  expect(decide).not.toHaveBeenCalled();
  expect(await suggest(body,decide)).toEqual({card:"compare",first:"04",second:"none"});
  expect(decide).toHaveBeenCalledWith({text:body.text},expect.any(Array));
  await expect(suggest(body,async () => ({card:{choice:"single"},first:{choice:"28"},second:{choice:"none"}}))).rejects.toThrow();
});

const observed = new Set(Array.from({length:10},(_,i)=> "2026-06-"+String(i+4).padStart(2,"0")));
const calendar = {...data.calendar,observed};
const pair = { ...plan, places:[data.sites[8],data.sites[7]], view:"compare" as const,
  age:2, metric:"sum" as const, from:5, to:23, hour:5 };
const live = (q:string) => interpretDraft(q,pair,data.sites,calendar);

it("patches only the named filter and never infers pins for unknown words",()=>{
  expect(live("前日は？").plan).toMatchObject({date:"2026-06-12",age:2,metric:"sum",from:5,to:23});
  expect(live("30代").groups).toEqual(pair.places.map(site=>[site]));
  expect(live("30代").plan).toMatchObject({age:3,metric:"sum"});
  expect(live("全年代").plan.age).toBeNull();
  expect(live("13時").plan).toMatchObject({age:2,hour:13,metric:"hour"});
  expect(live("北口").replace).toBe(true);
  expect(live("未解釈")).toMatchObject({recognized:false,groups:[]});
  expect(live("20代女性").askAge).toBe(true);
  expect(live("6/10から").incomplete).toBe(true);
  expect(continuePhrase("6/10","〜6/13")).toBe("6/10〜6/13");
  expect(continuePhrase("20代","30代")).toBe("30代");
});

it("uses inclusive ranges, discrete dates and keeps the map day separate",()=>{
  const days = ["2026-06-10","2026-06-11","2026-06-12","2026-06-13"];
  for (const q of ["6/10〜6/13","６月１０日から１３日まで","6/10-6/13"]) {
    expect(live(q)).toMatchObject({issue:"",card:"compare",plan:{date:days[0],assistDates:days}});
  }
  expect(live("6/10と6/13と6/10").plan.assistDates).toEqual([days[0],days[3]]);
  expect(live("6/6と6/13").plan.assistDates).toHaveLength(2);
  const base = {...pair,assistDates:days};
  expect(interpretDraft("終日",base,data.sites,calendar).plan.assistDates).toEqual(days);
  expect(interpretDraft("6/11",base,data.sites,calendar).plan.assistDates).toBeUndefined();
  const single = interpretDraft("マルート前の6/10と6/12を比較",plan,data.sites,calendar);
  expect(single.card).toBe("single");
  expect(single.plan.assistDates).toHaveLength(2);
});

it("rejects reversed, unavailable, forecast and oversized day sets",()=>{
  for (const q of ["6/13〜6/10","6/6〜6/13","6/10と6/14の予測","6/10と2/30"])
    expect(live(q).issue).toBeTruthy();
  const sparse = {...calendar,observed:new Set(["2026-06-10","2026-06-12"])};
  expect(interpretDraft("6/10〜6/12",plan,data.sites,sparse).issue).toContain("06-11");
});

it("keeps displayed hours for single dates and defaults initial or multi-day queries to full days",()=>{
  const hourly = {...pair,metric:"hour" as const,hour:13};
  const fromHour = (q:string) => interpretDraft(q,hourly,data.sites,calendar);
  const day = {metric:"sum",hour:5,from:5,to:23};
  expect(draft("6/6").plan).toMatchObject(day);
  for (const q of ["6/12","前日"]) {
    expect(fromHour(q).plan).toMatchObject({date:"2026-06-12",metric:"hour",hour:13,age:2});
    expect(fromHour(q).groups).toEqual(pair.places.map(s=>[s]));
  }
  expect(fromHour("6/12の北口中央").plan).toMatchObject(day);
  expect(fromHour("6/12の30代").plan).toMatchObject(day);
  for (const q of ["6/10と6/12","6/10〜6/12"]) {
    expect(fromHour(q).plan).toMatchObject({...day,age:2});
    expect(fromHour(q).groups).toEqual(pair.places.map(s=>[s]));
  }
  expect(fromHour("6/12の15時").plan).toMatchObject({metric:"hour",hour:15});
  expect(fromHour("6月12日12時から15時まで").plan).toMatchObject({metric:"sum",from:12,to:14});
  expect(fromHour("6/12の午後").askTime).toBe(true);
  expect(fromHour("30代").plan).toMatchObject({metric:"hour",hour:13,age:3});
  expect(fromHour("実測").plan).toMatchObject({metric:"hour",hour:13});
});

it("moves 北口中央 to the preceding day without losing the displayed time",()=>{
  const latest = "2026-12-31", previous = "2026-12-30";
  const dates = {...calendar,today:latest,latest,observed:new Set([previous,latest])};
  const start = interpretDraft("北口中央",initialSelection(data.sites,latest),data.sites,dates);
  expect(start.groups).toEqual([[data.sites[3]]]);
  expect(start.plan).toMatchObject({date:latest,metric:"hour",hour:11});
  const base = {...start.plan,places:start.groups[0]};
  const edit = (q:string) => interpretDraft(q,base,data.sites,dates);
  expect(edit("前日")).toMatchObject({issue:"",groups:start.groups,timeGiven:false,
    plan:{date:previous,metric:"hour",hour:11}});
  expect(edit("前日の15時").plan).toMatchObject({date:previous,metric:"hour",hour:15});
  expect(edit("前日の夕方").plan).toMatchObject({date:previous,metric:"sum",from:16,to:18});
  expect(edit("前日の終日").plan).toMatchObject({date:previous,metric:"sum",from:5,to:23});
  for (const metric of ["sum","mean"] as const) {
    const range = {...base,date:previous,metric,hour:12,from:12,to:14};
    expect(interpretDraft("翌日",range,data.sites,dates)).toMatchObject({issue:"",groups:start.groups,
      plan:{date:latest,metric,from:12,to:14}});
  }
});

it("anchors previous-day comparisons at the displayed observation with the same filters",()=>{
  const one = {...pair,view:"chart" as const, places:[pair.places[0]],metric:"hour" as const,hour:13};
  const fromOne = (text:string) => interpretDraft(text,one,data.sites,calendar);
  for (const q of ["前日と比較","前日と比べて","前日との差を教えて","前日比"]) {
    const d = fromOne(q);
    expect(d.card).toBe("single");
    expect(d.groups).toEqual([[one.places[0]]]);
    expect(d.plan).toMatchObject({date:"2026-06-13",assistDates:["2026-06-12","2026-06-13"],metric:"hour",hour:13,age:2});
  }
  expect(fromOne("前日").plan).toMatchObject({date:"2026-06-12",metric:"hour",hour:13});
  expect(fromOne("6/11を前日と比較").plan.assistDates).toEqual(["2026-06-10","2026-06-11"]);
  expect(fromOne("前日と比較、終日").plan.metric).toBe("sum");
  expect(live("前日と比較").groups).toEqual(pair.places.map(site=>[site]));
  expect(interpretDraft("マルート前を前日と比較",plan,data.sites,calendar).plan).toMatchObject({metric:"sum",from:5,to:23});
  expect(interpretDraft("前日と比較",one,data.sites,data.calendar).issue).toContain("2026-06-12");
  expect(interpretDraft("前日と比較",{...one,forecast:true},data.sites,calendar).issue).toContain("実測");
});

it("uses editable dayparts for map inputs, including a date, two pins and an attribute", () => {
  const evening = "6月12日の夕方、マルート前と地下道南口ってどっちが人多い？";
  const ask = {card:"compare",readiness:"select",showLocation:"show",showCalendar:"show",showTime:"ask",
    showAge:"hide",showGender:"hide",multiDay:"no"} as const;
  for (const layout of [undefined,ask]) {
    const result = interpretDraft(evening,plan,data.sites,calendar,layout);
    expect(result.groups.map(g=>g.map(s=>s.locationId))).toEqual([["09"],["08"]]);
    expect(result).toMatchObject({card:"compare",askTime:false,plan:{date:"2026-06-12",metric:"sum",from:16,to:18}});
  }
  expect(live("6月12日のお昼頃に中央通りを歩いてた20代ってどれくらい？")).toMatchObject({
    askTime:false,plan:{age:2,from:11,to:13,metric:"sum"}});
  expect(live("朝の通勤時間帯")).toMatchObject({plan:{from:7,to:9}});
  expect(live("朝")).toMatchObject({plan:{from:6,to:9}});
  expect(live("6/10から6/12までの夕方")).toMatchObject({plan:{from:16,to:18,assistDates:["2026-06-10","2026-06-11","2026-06-12"]}});
});
it("does not convert a peak question, clock or ambiguous range into a preset", () => {
  expect(live("総曲輪で一番人通りが多くなるのって何時頃？")).toMatchObject({card:"peak",askTime:false});
  expect(live("夕方の5時")).toMatchObject({plan:{hour:17,metric:"hour"}});
  for (const text of ["お昼すぎ","夕方の5時半","朝から夕方","昼から","昼まで","夕方か朝"]) {
    expect(live(text),text).toMatchObject({askTime:true});
  }
});
it("validates every day of a manually selected period including the last day", () => {
  expect(dateRange("2026-06-04","2026-06-10",calendar).days).toHaveLength(7);
  expect(dateRange("2026-06-04","2026-06-11",calendar).issue).toContain("7日");
  expect(dateRange("2026-06-11","2026-06-10",calendar).issue).toBeTruthy();
  const leap = { ...calendar, observed:new Set(["2024-02-28","2024-02-29","2024-03-01"]) };
  expect(dateRange("2024-02-28","2024-03-01",leap).days).toEqual([...leap.observed]);
  leap.observed.delete("2024-02-29");
  expect(dateRange("2024-02-28","2024-03-01",leap).issue).toContain("2024-02-29");
});

it("uses the hybrid gate for additional decisions and keeps invalid dates local", () => {
  for (const [q,review] of [
    ["6/12の退勤後、マルート前と地下道南口を比較して","time"],
    ["この2か所の差が昨日一番小さかったのは何時？","analysis"],
    ["フェリオで6/10から6/12に最も混んだのは何日の何時？","analysis"],
    ["昨日の夕方、前週の同じ曜日と比べて通過数が一番増えたのはどこ？","analysis"],
    ["昨日のマルート前の売上はいくら？","unsupported"],
  ]) {
    const d = live(q);
    expect(d.review,q).toBe(review);
    expect(needsLayout(q,d,true),q).toBe(review !== "unsupported");
  }
  for (const q of ["前日と比較して","6/12の夕方、マルート前と地下道南口ってどっちが人多い？",
    "6/12の退勤後の18時台、マルート前の通過数は？","退勤後のマルート前と","6/31の退勤後、マルート前を見せて"]) {
    expect(needsLayout(q,live(q),true),q).toBe(false);
  }
  const q = "昨日の退勤後のマルート前を見たい";
  expect(needsLayout(q,live(q))).toBe(false);
});

it("routes an explicit busiest-place question to all cameras even after a pair", () => {
  const pair = {...plan,view:"compare" as const, places:data.sites.slice(0,2)};
  for (const base of [plan,pair]) {
    const result = interpretDraft("6月13日に一番人が多かった地点は？",base,data.sites,data.calendar);
    expect(result).toMatchObject({card:"rank",groups:[],plan:{date:"2026-06-13"}});
    expect(needsLayout("6月13日に一番人が多かった地点は？",result,true)).toBe(false);
  }
  expect(interpretDraft("6月13日にして",pair,data.sites,data.calendar).card).toBe("compare");
  expect(draft("マルート前で一番人が多い時間は何時？").card).toBe("peak");
});

it("keeps forecast and observed readings separate when changing the map day", () => {
  const { read } = readTools(data);
  const result = draft("今日のマルート前の11時の予測を前週と比較");
  expect(result.issue).toBe("");
  expect(draft("今日の予測を前週の実測と比較").plan.assistForecastDate).toBe(plan.date);
  const current = {...result.plan, places:[data.sites[8]]};
  const dates = ["2026-06-06","2026-06-13"];
  expect(selectedDays(current)).toEqual(dates);
  const prior = comparisonDay(current,dates[0]);
  expect(prior.forecast).toBe(false);
  expect(comparisonDay(prior,dates[1]).forecast).toBe(true);
  for (const p of [current,prior]) {
    const values = selectedDays(p).map(date => read(comparisonDay(p,date),p.places[0]));
    expect(values).toEqual([100,234]);
    expect(compareValues(values[0],values[1])).toMatchObject({difference:134,percent:134});
  }
});

it("compares from a forecast-only day and reports missing prior observations", () => {
  const base = {...plan,view:"chart" as const,forecast:true,places:[data.sites[8]]};
  const compare = (observed:Set<string>) => interpretDraft("前週と比べて",base,data.sites,{...data.calendar,observed});
  expect(compare(new Set(["2026-06-06"])).plan.assistForecastDate).toBe(base.date);
  expect(compare(new Set()).issue).toContain("2026-06-06");
});
