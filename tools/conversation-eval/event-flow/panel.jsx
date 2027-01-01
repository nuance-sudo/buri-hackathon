import { setupVenues, setupDialogue, setup, short } from "./fixture.mjs";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { flushSync } from "react-dom";
import { fixture } from "../replay.mjs";
import { TestLogControls } from "../../../apps/web/src/conversation/TestLogControls.tsx";
import { useTestRecorder } from "../../../apps/web/src/conversation/test-recorder.ts";
import { AssistPanel } from "../../../apps/web/src/conversation/AssistPanel.tsx";
import { initialSelection } from "../../../apps/web/src/conversation/selection-state.ts";
import { cameraNames } from "../../../src/conversation/assist.ts";

import { MapDates } from "../../../apps/web/src/conversation/map-events.ts";
const data = fixture();
const testMap={show(){},rows:[
  ["冬のイルミネーション","環水公園"],["企画展 ガウディ展 建築と自然の世界","グランドプラザ"],
].map(([name,venue])=>({item:{name,venue,date:"2026-06-13"},labels:[venue],sources:new Set(),
  rings:[[[137.214,36.689],[137.215,36.689],[137.215,36.690],[137.214,36.689]]]}))};
data.sites.forEach((site,i) => site.displayName = cameraNames[i]);
if (window.dialogue) setupDialogue(data, testMap);
else setup(data, testMap);
window.setupVenues=()=>setupVenues(data,testMap);
function project(p) {
  if (p.view === "home") return {view:"home"};
  const dates = [p.date,...(p.assistDates??[]).filter(d=>d!==p.date)];
  return {view:p.view,hour:p.hour,places:p.places.map(s=>s.locationId),
    days:dates.map(short), event:p.assistEvent,
    time:p.metric==="hour"?String(p.hour):p.metric==="peak"?"peak":p.from+"-"+p.to,
    age:p.age,forecast:!!p.forecast};
}
const root = createRoot(document.body.appendChild(document.createElement("div")));
let serial = 0;
window.start = () => {
  const home = revision => initialSelection(data.sites, data.calendar.latest, data.version, revision);
  const actions = { current: null };
  const trace = window.trace = { maps: [] };
  function App() {
    const [plan, set] = useState(() => home(0));
    const [open, show] = useState(true);
    const recorder = useTestRecorder(window.mockLog ? { token: "mock" } : null, open);
    function apply(p, _, done) {
      if (window.mockLog) recorder.record(plan, p, {kind: "manual"});
      trace.maps.push(project(p));
      set({ ...p, revision: plan.revision + 1 });
      done?.();
    }
    return open ? <MapDates.Provider value={testMap}>
      <AssistPanel {...{ plan, data, actions, apply, layout: window.testLayout }} busy={false}
        recording={window.mockLog && <TestLogControls {...recorder.controls} assist />}
        cancel={() => {}} close={() => show(false)} clear={() => apply(home(plan.revision + 1))} />
    </MapDates.Provider> : null;
  }
  flushSync(() => root.render(<App key={++serial} />));
};
