import { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { fixture } from "../replay.mjs";
import { AssistPanel } from "../../../apps/web/src/conversation/AssistPanel.tsx";
import { initialSelection } from "../../../apps/web/src/conversation/selection-state.ts";
import { cameraNames } from "../../../src/conversation/assist.ts";

const data = fixture();
const day = n => "2026-06-" + String(n).padStart(2,"0");
const dates = ["2025-04-01", ...[6,8,9,10,11,12,13].map(day)];
data.sites.forEach((site,i) => site.displayName = cameraNames[i]);
data.calendar.observed = new Set(dates);
data.calendar.predicted = new Set([day(14)]);
for (const date of dates) data.days.set(date,data.days.get(day(13)));
// Isolate the December experiment from the existing June test calendar.
const december = fixture();
december.sites = data.sites;
const measured = Array.from({length:25}, (_,i)=>"2026-12-"+String(i+1).padStart(2,"0"));
december.calendar = {today:"2026-12-26",latest:measured.at(-1),observed:new Set(measured),predicted:new Set()};
// Deterministic hourly variation for the generated breakdown. No live counts.
december.days = december.measured = new Map(measured.map((date,i)=>[date, {
  hasAttributes:true,
  observe({locationId},hour,age) {
    const site = Number(locationId);
    return 80 + (site*49 + hour*17 + i*site*3 + hour*hour*site) % 205 + (age??0);
  },
}]));
december.predictions = new Map();
// A historical selection viewed after New Year. Control the prior day's
// coverage separately from an observed day with a missing hourly value.
function comparisonData(baseline) {
  const dates = ["2026-12-23","2026-12-29","2026-12-30"];
  if (baseline === "absent") dates.shift();
  const calendar = {today:"2027-01-01",latest:dates.at(-1),observed:new Set(dates),predicted:new Set()};
  const days = new Map(dates.map(d=>[d,{hasAttributes:true,observe:(_,hour)=>
    d.endsWith("-23") && (baseline === 0 || (baseline === null && hour === 12)) ? baseline : Number(d.slice(-2))}]));
  return {...data,calendar,days,measured:days,predictions:new Map()};
}
function initial(base,home) {
  if (base?.comparison) return {...home(0),view:"chart",metric:"sum",hour:5,places:[data.sites[3]]};
  if (base === "N" || base === "home") return home(0);
  if (base === "pair") return {...home(0),view:"compare",metric:"sum",hour:5,
    places:[data.sites[8],data.sites[7]]};
  const pair = base === "P";
  return {...home(0),view:pair?"compare":"chart",hour:13,age:pair?2:null,
    places:pair?[data.sites[8],data.sites[7]]:[data.sites[8]],
    ...(base === "D" && {date:day(10),assistDates:[day(10),day(12)]})};
}
function project(p) {
  if (p.view === "home") return {view:"home"};
  const dates = [p.date,...(p.assistDates??[]).filter(d=>d!==p.date)];
  return {view:p.view,places:p.places.map(s=>s.locationId),
    days:dates.map(d=>d.startsWith("2026-06-")?Number(d.slice(-2)):d),
    time:p.metric==="hour"?String(p.hour):p.metric==="peak"?"peak":p.from+"-"+p.to,
    age:p.age,forecast:!!p.forecast};
}
const root = createRoot(document.body.appendChild(document.createElement("div")));
let serial = 0;
window.start = (base,answers,delay,fault,mode) => {
  const scenario = base?.comparison ? comparisonData(base.baseline) : base === "home" || base === "pair" ? december : data;
  const home = revision => initialSelection(scenario.sites,scenario.calendar.latest,scenario.version,revision);
  const actions = {current:null};
  const at = performance.now();
  const trace = window.trace = {calls:[],maps:[],events:[],ui:[],aborts:[],drift:false};
  const mark = (kind,value) => trace.events.push({kind,value,ms:Math.round(performance.now()-at)});
  window.pick = () => actions.current.pick(data.sites[19]);
  window.escapeDraft = () => actions.current.escape();
  async function layout(body,signal) {
    const i = trace.calls.length;
    trace.calls.push(body);
    mark("request",i);
    signal.addEventListener("abort",()=>trace.aborts.push(i));
    const answer = answers[i];
    if (!answer || (answer.request && JSON.stringify(body)!==JSON.stringify(answer.request))) {
      trace.drift = true;
      throw Error("Different input");
    }
    // The late transport deliberately ignores AbortSignal.
    if (!i && delay) await new Promise(r=>setTimeout(r,delay));
    if (!i && fault==="invalid") return {...answer.reply,card:"invalid"};
    if (!i && fault==="error") throw Error("Unavailable");
    if (!i && fault==="timeout") throw new DOMException("Timeout","TimeoutError");
    return answer.reply;
  }
  function App() {
    const [plan,set] = useState(()=>initial(base,home));
    const [open,show] = useState(true);
    function apply(p,_,done) {
      trace.maps.push(project(p)); mark("map",trace.maps.length);
      set({...p,revision:plan.revision+1}); done?.();
    }
    return open ? <AssistPanel {...{plan,data:scenario,actions,apply}}
      layout={mode==="local" ? undefined : layout}
      requestWhen={mode==="B" ? (q,d)=>!!q.trim() && !d.comparePrior : undefined} busy={false}
      cancel={()=>{}} close={()=>show(false)} clear={()=>apply(home(plan.revision+1))}/> : null;
  }
  flushSync(()=>root.render(<App key={++serial}/>));
  window.capture = () => {
    const el = s => document.querySelector(s);
    if (base?.comparison) {
      trace.daily = el(".as-daily")?.innerText;
      trace.warning = el(".as-warn")?.textContent;
      trace.hasB = !!el('[aria-label="地点B"]');
    }
    const ui = new Set();
    const panel = el(".as-panel");
    const insight = el(".as-insight");
    trace.insight = insight ? {
      text:insight.textContent, summary:el(".as-insight strong").textContent,
      view:el(".as-insight table")?"table":"bars",
      rows:insight.querySelectorAll("li, tbody tr").length,
    } : null;
    if (panel && !el(".as-status")) {
      const tab = [...document.querySelectorAll(".as-tabs button")].findIndex(b=>b.ariaPressed==="true");
      if (tab>=0) ui.add(["単一","比較","ピーク","順位"][tab]);
      if (el(".as-summary")) {
        const heading=el(".as-summary-controls b")?.textContent;
        ui.add(heading==="通過数ランキング"?"順位":heading==="2地点の比較"?"比較":
          el(".as-result small")?.textContent.includes("最多の時間帯")?"ピーク":"単一");
      }
      if (el(".as-pair + p")) ui.add("地点候補");
      if (el('.as-picker[aria-label="日付の選択"]')) ui.add("暦");
      if (el(".as-ages")) { ui.add("年代"); ui.add("性別"); }
      if (el(".as-time-picker")) ui.add("時間");
      if (el(".as-daily")) ui.add("日別");
      if (el(".as-warn")) ui.add("注意");
      if (scenario === december && el(".as-warn")) trace.warning = el(".as-warn").textContent;
      if (panel.textContent.includes("どちらを変更")) ui.add("変更先");
      if (panel.textContent.includes("年代か性別を1つ")) ui.add("属性確認");
      if (panel.textContent.includes("表示したい内容") ||
          (tab===1 && el(".as-pair + p") && el(".as-pair select")?.value)) ui.add("確認");
    }
    if (el(".as-status button")) ui.add("再試行");
    if (ui.size) { trace.ui.push([...ui]); mark("ui",[...ui]); }
    trace.open = !!panel;
    trace.stage = panel?.dataset.stage;
  };
};
