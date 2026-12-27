/// <reference types="vite/client" />
import { analysisTurn } from "../apps/web/src/conversation/assist-context.js";
import { layoutRequest } from "../src/conversation/assist-b.js";
import { interpretDraft, needsLayout } from "../apps/web/src/conversation/assist-draft.js";
import { expect, it, vi } from "vitest";
import type { AssistAnalysis } from "../src/conversation/assist-analysis.js";
import { AssistComputeError, computeAssist, displayedAnalysis } from "../apps/web/src/conversation/assist-compute.js";
import { initialSelection } from "../apps/web/src/conversation/selection-state.js";
import type { DemoData } from "../apps/web/src/conversation/snapshot.js";
// @ts-expect-error Synthetic fixture.
import { fixture } from "../tools/conversation-eval/replay.mjs";

function demo() {
  const data: DemoData = fixture();
  const dates = [18,19,20,25].map(n=>"2026-12-"+n);
  data.calendar = {today:"2026-12-26",latest:dates[3],observed:new Set(dates),predicted:new Set()};
  data.days.clear();
  for (const date of dates) data.measured.set(date,{hasAttributes:true,observe(site,h,age) {
    const id = Number(site.locationId);
    if (age === 9) return id * 3;
    if (date === dates[1] && id === 17 && h === 21) return 2000;
    if (date === dates[0] && h === 12 && id === 1) return 800;
    if (date === dates[0] && h === 12 && id === 2) return 801;
    if (date === dates[3]) {
      if (id === 6 && h === 16) return null;
      if (id === 9 && h === 17) return 502;
      if (id === 8 && h === 17) return 501;
      if (id === 9 && h === 22) return 900;
      if (id === 8 && h === 20) return 0;
    }
    return id === 8 ? 50 : 100;
  }});
  const base = initialSelection(data.sites,dates[3]);
  const pair = {...base,view:"compare" as const,places:[data.sites[8],data.sites[7]],metric:"sum" as const};
  const run = (operation:AssistAnalysis["operation"],text:string,context=base,threshold:number|null=null,signal=new AbortController().signal) =>
    computeAssist(data,context,text,{operation,view:"table",text:"比較します。",threshold},signal);
  return {data,base,pair,run};
}

it("Q05, Q18 use the whole district, a single attribute and the exact count boundary",async()=>{
  const {run,base} = demo();
  const rank = await run("rank","富山駅周辺で女性の通行量が一番多い場所を知りたい");
  expect(rank.rows).toHaveLength(13);
  expect(rank.rows[0]).toMatchObject({label:"パティオさくら",value:39});
  expect(rank.scope).toContain("推定女性");
  expect(rank.routes).toContain("age:9");
  const q = "富山駅周辺で12月18日のお昼に通過数が千件を超えた地点を全部挙げて";
  const above = await run("above",q,base,1000);
  expect(above.rows).toEqual([{label:"アーバンプレイス",value:1001}]);
  expect(above.routes).toEqual(expect.arrayContaining(["threshold:1000","minimum:1001"]));
  expect(above.comparisonDates).toEqual(["2026-12-18"]);
  expect((await run("above",q.replace("千件を超えた","１，０００件以上の"),base,1000)).rows).toHaveLength(2);
  expect((await run("above",q.replace("千件","二千件"),base,2000)).rows).toEqual([]);
  await expect(run("above",q,base,999)).rejects.toBeInstanceOf(AssistComputeError);
});

it("Q14, Q15 search each hour and location across the requested window or dates",async()=>{
  const {run,pair} = demo();
  const evening = await run("peak","この2か所、夕方に1時間だけ下見するなら人通りの多さでどっちの何時にする？",pair);
  expect(evening.rows).toHaveLength(6);
  expect(evening.rows[0]).toEqual({label:"マルート前 17時台",value:502});
  expect(evening.scope).toContain("16〜18時台");
  const peak = await run("peak","総曲輪フェリオで12月18日から20日までの3日間を通して一番混んだのは何日の何時？");
  expect(peak.rows).toHaveLength(57);
  expect(peak.comparisonDates).toEqual(["2026-12-18","2026-12-19","2026-12-20"]);
  expect(peak.rows[0]).toEqual({label:"総曲輪フェリオ 12/19 21時台",value:2000});
});

it("Q16 compares the same complete window exactly seven days apart",async()=>{
  const {data,run} = demo();
  const ensure = vi.spyOn(data,"ensureMeasurements");
  const result = await run("week_gain","昨日の夕方、前週の同じ曜日と比べて通過数が一番増えたのはどこ？");
  expect(ensure).toHaveBeenCalledWith(["2026-12-18","2026-12-25"],expect.any(AbortSignal));
  expect(result.rows[0]).toEqual({label:"地下道南口",value:451,detail:"150件 → 601件"});
  expect(result.rows).toHaveLength(26);
  expect(result.note).toContain("欠測");
  const display = displayedAnalysis({operation:"week_gain",view:"bars",threshold:null,text:"比較します。"},result);
  expect(display).toMatchObject({
    comparisonDates:["2026-12-18","2026-12-25"],
    routes:expect.arrayContaining(["operation:week_gain","view:bars","from:16","to:18","age:none"]),
  });
  expect(display.answer.split("\n")).toEqual([
    result.summary, result.scope, result.note, "前週との差",
    "地下道南口 150件 → 601件 +451件",
    "マルート前 300件 → 702件 +402件", "親水広場 300件 → 300件 0件",
  ]);
});

it("Q17 keeps both selected sites, takes absolute gaps and preserves observed zeros",async()=>{
  const {pair,run} = demo();
  const q = "この2か所の差が一番小さかったのは昨日の何時台？";
  const gap = await run("min_gap",q,pair);
  expect(gap.rows[0]).toEqual({label:"17時台",value:1,detail:"502件 / 501件"});
  const display = displayedAnalysis({operation:"min_gap",view:"table",threshold:null,text:"比較します。"},gap);
  expect(display.routes).toContain("places:09.08");
  expect(display.answer).toContain("17時台 502件 / 501件 1件");
  expect(display.answer.split("\n").slice(-5).map(line => line.split(" ")[0]))
    .toEqual(gap.rows.slice(0,5).map(row => row.label));
  expect((await run("max_gap",q.replace("小さ","大き"),pair)).rows[0]).toMatchObject({label:"22時台",value:850});
  expect((await run("low","昨日の地下道南口、空いているのは何時？")).rows[0]).toMatchObject({label:"地下道南口 20時台",value:0});
  expect(pair.places.map(p=>p.locationId)).toEqual(["09","08"]);
  await expect(run("min_gap",q)).rejects.toBeInstanceOf(AssistComputeError);
  await expect(run("max_gap",q,pair)).rejects.toBeInstanceOf(AssistComputeError);
  await expect(run("peak",q,pair)).rejects.toBeInstanceOf(AssistComputeError);
});

it("rejects unavailable or ambiguous operands and discards cancelled reads",async()=>{
  const {data,run,base} = demo();
  const ensure = vi.spyOn(data,"ensureMeasurements");
  for (const q of ["富山駅のピークは何時？","12月31日のマルート前のピークは？","マルート前で20代女性のピークは？","マルート前でお弁当の売上のピークは？"])
    await expect(run("peak",q)).rejects.toBeInstanceOf(AssistComputeError);
  expect(ensure).not.toHaveBeenCalled();
  const controller = new AbortController();
  ensure.mockImplementationOnce(async()=>controller.abort());
  await expect(run("peak","マルート前のピークは？",base,null,controller.signal)).rejects.toMatchObject({name:"AbortError"});
  data.measured.clear();
  await expect(run("peak","マルート前のピークは？")).rejects.toThrow("実測値");
});

it("uses a labelled proxy for after-work peaks, respecting an explicit window and site",async()=>{
  const {run} = demo();
  const q = "仕事帰りの人が多そうな時間帯";
  const total = await run("peak",q);
  expect(total.rows).toHaveLength(4);
  expect(total.rows[0]).toEqual({label:"17時台",value:3503});
  expect(total.scope).toContain("27/27地点");
  expect(total.note).toContain("仮に17〜20時台");
  expect(total.routes).toEqual(expect.arrayContaining(["from:17","to:20"]));
  expect(total.routes.filter(route => route.startsWith("places"))).toEqual([
    "places:01.02.03.04.05.06.07.08.09.10.11.12.13.14.15.16.17.18.19.20.21.22.23.24",
    "places2:25.26.27",
  ]);
  expect(total.routes.every(route=>/^[a-zA-Z0-9_.:-]{1,80}$/.test(route))).toBe(true);
  const named = await run("peak","マルート前で夕方、"+q);
  expect(named.rows).toHaveLength(3);
  expect(named.scope).toContain("16〜18時台");
  expect(named.note).not.toContain("仮に");
});

it("reports the displayed message without inventing conditions for an unfinished analysis",()=>{
  const plan = {operation:"clarify",view:"table",threshold:null,text:"何時ごろですか？"} as const;
  expect(displayedAnalysis(plan,plan.text)).toEqual({
    answer:plan.text,routes:["operation:clarify","view:table"],
  });
  expect(displayedAnalysis({...plan,operation:"unsupported"},plan.text).routes)
    .toEqual(["operation:unsupported","view:table"]);
  expect(displayedAnalysis({...plan,operation:"peak"},"実測値が不足しています。")).toEqual({
    answer:"実測値が不足しています。",routes:["operation:peak","view:table","status:error"],
  });
});


it("keeps the actual comparison for reverse, prior week and attribute follow-ups", async () => {
  const {data,pair,run} = demo();
  const first = await run("max_gap","この２つって何時ごろに一番差が開くの？",pair);
  const reverse = analysisTurn("逆に一番近いのは？",pair,first.memory);
  expect(reverse.context.previous?.scope.places).toEqual(["マルート前","地下道南口"]);
  expect(reverse.expected).toBe("min_gap");
  const follow = (turn:typeof reverse, operation=turn.expected!) =>
    computeAssist(data,turn.selection,turn.text,{operation,view:"table",text:"比較します。",threshold:null},
      new AbortController().signal,turn.expected);
  await expect(follow(reverse,"peak")).rejects.toBeInstanceOf(AssistComputeError);
  const second = await follow(reverse);
  expect(second.rows[0]).toMatchObject({label:"17時台",value:1});
  const week = await follow(analysisTurn("先週も同じ傾向？",pair,second.memory));
  expect(week.comparisonDates).toEqual(["2026-12-18"]);
  const women = await follow(analysisTurn("女性だけだと？",pair,week.memory));
  expect(women.scope).toContain("推定女性");
  expect(women.comparisonDates).toEqual(["2026-12-18"]);
  expect(pair.date).toBe("2026-12-25");
  expect(pair.age).toBeNull();
  expect(analysisTurn("逆に一番近いのは？",pair).expected).toBeUndefined();
  expect(analysisTurn("昨日のマリエは？",pair,first.memory).expected).toBeUndefined();
  const req = {assistB:true,phase:"submit",text:"逆に一番近いのは？",current:"compare",multiple:false,
    answerability:true,responses:"include_clarify",context:reverse.context};
  expect(layoutRequest.safeParse(req).success).toBe(true);
  expect(layoutRequest.safeParse({...req,context:{...req.context,history:["secret"]}}).success).toBe(false);
});

it("filters the increase, not the current count, and scopes after-work totals to the station", async () => {
  const {run,base} = demo();
  const q = "先週より100人以上増えた場所を教えて";
  const week = await run("week_gain",q,base,100);
  expect(week.rows.map(r=>r.value)).toEqual([1202,401]);
  await expect(run("week_gain",q,base,99)).rejects.toThrow();
  const peak = await run("peak","富山駅周辺で仕事帰りの人を狙うなら何時ごろがいい？");
  expect(peak.scope).toContain("富山駅周辺");
  expect(peak.rows).toHaveLength(4);
});

it("keeps a single selected camera and commute window when asking for the count",()=>{
  const {base,data}=demo();
  const selected={...base,view:"chart" as const,places:[data.sites[8]],metric:"sum" as const,from:7,to:9};
  const q="どれくらい人とおるの？";
  const draft=interpretDraft(q,selected,data.sites,data.calendar);
  expect(needsLayout("C",q,draft,true)).toBe(false);
  expect(draft.groups).toEqual([selected.places]);
  expect(draft.plan).toMatchObject({from:7,to:9,metric:"sum"});
  expect(analysisTurn(q,base).context.selection.places).toEqual([]);
});
