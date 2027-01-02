/// <reference types="vite/client" />
import { expect, it } from "vitest";
import { interpretDraft, needsLayout } from "../apps/web/src/conversation/assist-draft.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
// @ts-expect-error Synthetic fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

const {sites}: DemoData = fixture();
const week = ["2026-12-23","2026-12-30"];
const calendar = {today:"2027-01-01", latest:week[1], predicted:new Set<string>(),
  observed:new Set([...week,"2026-12-29","2027-01-06","2024-02-29","2024-03-01"])};
const one = {...initialSelection(sites,week[1]),view:"chart" as const,places:[sites[3]],
  metric:"sum" as const,from:16,to:18,hour:16,age:2};
const draft = (q:string,cal=calendar) => interpretDraft(q,one,sites,cal);

it.each(["2026年12月30日と12月23日","12月23日と2026年12月30日","2026年12月23日と12月30日",
  "12月30日と12月23日","12/23と12/30","2026年12月30日と23日","2026-12-23と2026-12-30"])
  ("resolves %s in the shared year even when this year's data exists",dates=>{
    const q = "北口中央の"+dates+"を比較";
    const d = draft(q,{...calendar,observed:new Set([...calendar.observed,"2027-12-23","2027-12-30"])});
    expect(d).toMatchObject({card:"single",groups:[one.places],issue:"",plan:{assistDates:week}});
    expect(needsLayout(q,d,true)).toBe(false);
  });

it("requires clarification for an ambiguous year boundary and validates leap days",()=>{
  expect(draft("12/30と1/6を比較")).toMatchObject({card:"single",issue:expect.stringContaining("年")});
  expect(draft("2026/12/30と2027/1/6を比較").plan.assistDates).toEqual([week[1],"2027-01-06"]);
  expect(draft("2024/2/29と3/1を比較").plan.assistDates).toEqual(["2024-02-29","2024-03-01"]);
  expect(draft("2026/2/29と3/1を比較").issue).toBeTruthy();
  expect(draft("12/23").previousActual).toBe(week[0]);
});

it("keeps unavailable dates local without adding a second place",()=>{
  for (const predicted of [new Set<string>(),new Set([week[0]])]) {
    for (const q of ["北口中央の2026年12月30日と12月23日を比較","先週との比較"]) {
      const d = draft(q,{...calendar,observed:new Set([week[1]]),predicted});
      expect(d).toMatchObject({card:"single",groups:[one.places],issue:expect.stringContaining(week[0])});
      expect(needsLayout(q,d,true)).toBe(false);
    }
  }
});

it.each(["先週との違いは","先週との比較","北口中央の先週との比較","前週と比較して"])(
  "compares locally with the same filters for %s",q=>{
    const d = draft(q);
    expect(d).toMatchObject({card:"single",groups:[one.places],issue:"",
      plan:{date:week[1],assistDates:week,age:2,from:16,to:18,metric:"sum"}});
    expect(needsLayout(q,d,true)).toBe(false);
  });

it("keeps date navigation, analysis and place comparisons distinct",()=>{
  expect(draft("先週").plan.date).toBe(week[0]);
  expect(draft("先週").plan.assistDates).toBeUndefined();
  expect(draft("前日との比較").plan.assistDates).toEqual(["2026-12-29",week[1]]);
  for (const q of ["先週より増えた理由は","先週より一番増えた地点は","地点ランキングを先週と比較"]) {
    expect(draft(q).review).toBe("analysis");
    expect(needsLayout(q,draft(q),true)).toBe(true);
  }
  expect(draft("北口中央と").card).toBe("compare");
  for (const q of ["北口中央と地下道南口を比較","北口中央と地下道南口の12/23と12/30を比較"]) {
    expect(draft(q)).toMatchObject({card:"compare",groups:[[sites[3]],[sites[7]]]});
  }
  const pair = {...one,view:"compare" as const,places:[sites[3],sites[7]]};
  const d = interpretDraft("先週との比較",pair,sites,calendar);
  expect(d).toMatchObject({card:"compare",groups:pair.places.map(s=>[s]),plan:{assistDates:week}});
  const forecast = {...one,forecast:true,age:null};
  expect(interpretDraft("先週との比較",forecast,sites,calendar).issue).toContain("予測がありません");
  const available = {...calendar,predicted:new Set([week[1]]),observed:new Set([week[0]])};
  expect(interpretDraft("先週との比較",forecast,sites,available)).toMatchObject({
    issue:"",plan:{assistDates:week,assistForecastDate:week[1],forecast:true,from:16,to:18,metric:"sum"},
  });
});
