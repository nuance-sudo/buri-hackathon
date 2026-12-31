/// <reference types="vite/client" />
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { editions, eventSelection } from "../apps/web/src/event-history.js";
import { noonWeather } from "../apps/web/src/calendar-weather.js";
import { interpretDraft, needsLayout } from "../apps/web/src/conversation/assist-draft.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
import type { WeatherHour } from "../src/contracts/models.js";
// @ts-expect-error Synthetic fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const data:DemoData = fixture();
const start = initialSelection(data.sites,data.calendar.latest);
const festival = ["2026-05-31","2026-06-01","2026-06-02"];
const dates = ["2026-05-24","2026-05-25","2026-05-26",...festival];
const calendar = {...data.calendar,today:"2026-12-27",observed:new Set(dates)};
const draft = (text:string,base=start)=>interpretDraft(text,base,data.sites,calendar);

it("retains all published sessions and sources from the prototype",()=>{
  const html = readFileSync("docs/map-prototype.html","utf8");
  const entries = JSON.parse(html.split('id="calendar-events">')[1].split("</script>")[0]);
  for (const entry of entries) {
    const matches = editions.filter(e=>e.name===entry.name && e.source===entry.sourceUrl);
    expect(matches.flatMap(e=>e.dates).filter(d=>d.startsWith("2026")).sort())
      .toEqual(entry.sessions.map((s:{dateJst:string})=>s.dateJst).sort());
  }
});

it("resolves the festival locally, including cross-month follow-ups and attributes",()=>{
  const q = "山王まつりの総曲輪の人通りは？";
  const first = draft(q);
  expect(needsLayout(q,first)).toBe(false);
  expect(first.groups[0].map(s=>s.locationId)).toEqual(["17","16","19","18"]);
  expect(first.plan.assistDates).toEqual(festival);
  const base = {...first.plan,places:[first.groups[0][0]],age:2,from:16,to:18};
  const next = draft("前の週と比較して",base);
  expect(next.plan).toMatchObject({assistDates:dates,age:2,from:16,to:18,metric:"sum"});
  expect(next.groups).toEqual([base.places]);
  expect(eventSelection(dates)?.comparison).toBe(true);
  expect(draft("山王祭の総曲輪を前週と比較").plan.assistDates).toEqual(dates);
  expect(draft("夕方の20代だけだと？",{...next.plan,places:base.places}).plan.assistDates).toEqual(dates);
});

it("does not substitute another year or partially covered week",()=>{
  expect(draft("去年の山王まつり").issue).toContain("2025-05-31");
  expect(draft("2024年の山王まつり").issue).toContain("未登録");
  const result = interpretDraft("山王まつりを前週と比較",start,data.sites,
    {...calendar,observed:new Set(dates.slice(1))});
  expect(result.issue).toContain(dates[0]);
  expect(result.plan.assistDates).toBeUndefined();
  expect(eventSelection(dates.slice(1))).toBeUndefined();
});

it("uses noon observations, keeps zero rain distinct from sun and leaves missing data blank",()=>{
  const row = {hourJst:12,metricKey:"weather_label",rawValue:"曇",qualityFlag:"normal",isPrimarySource:true} as WeatherHour;
  expect(noonWeather([row],1)?.title).toContain("観測 曇");
  expect(noonWeather([{...row,hourJst:11}])?.title).toBe("11時の観測 曇");
  expect(noonWeather([])).toBeUndefined();
  expect(noonWeather([],0)?.title).toContain("降水予報 0 mm");
  expect(noonWeather([],1)?.icon).toBe("予☂");
});
