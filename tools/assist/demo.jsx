// Offline demo only. Use the same component and map with a deterministic fixture.
import React from "react";
import { createRoot } from "react-dom/client";
import "../../apps/web/src/pulse/simple-map.css";
import "../../apps/web/src/styles.css";
import { ConversationMap } from "../../apps/web/src/conversation/ConversationMap";
import { cameraNames } from "../../src/conversation/assist";
import { expectedTool, resolvePurpose } from "../../src/conversation/contract";
import { fixtureResponses } from "../loop/conversation-fixture.mjs";

const fixture = fixtureResponses({
  fullDay:true,siteNames:Object.fromEntries(cameraNames.map((s,i)=>[String(i+1).padStart(2,"0"),s])),
  adjustCount(row) {
    const n=Number(row.locationId), h=row.hourJst, d=Number(row.observedDateJst.slice(-2));
    const wave = (peak,width) => Math.exp(-(((h-peak)/width)**2));
    const total = Math.round((40+((n*17+d*7)%51))*(1+wave(n<=13?8:11,1.5)+2*wave(12+n%3,2)+1.4*wave(17+n%4,2)));
    const counts = [3,8,18,16,14,11,7,5,39,43].map(v=>Math.floor(v*total/100));
    return {...row,passingCount:total,...Object.fromEntries(["age0","age10","age20","age30","age40","age50","age60","age70Plus","male","female"].map((v,i)=>[v+"Count",counts[i]]))};
  },
  forecastValue:(_,id,h) => 90+Number(id)+120*Math.sin(h/24*Math.PI)**2,
});
const nativeFetch = window.fetch;
window.fetch = async (key, init) => {
  if (String(key).startsWith("blob:")) return nativeFetch(key,init);
  if (!String(key).startsWith("./")) throw Error("Offline");
  const url = new URL(key,"https://fixture.invalid/");
  if (url.pathname === "/conversation") {
    const q = JSON.parse(init.body), t = resolvePurpose(q,q.purpose);
    const agent = !["direct","clarify"].includes(t.need);
    return Response.json({version:2,provider:"fixed",choice:agent?"analysis":t.need==="direct"?t.candidate.view:"clarify",
      purpose:t.purpose,need:t.need,...(agent && {agent:"fixed",tool:expectedTool(t)})});
  }
  return Response.json(fixture(url.pathname,url.searchParams),{headers:{"x-snapshot-version":"demo"}});
};
createRoot(document.getElementById("root")).render(<ConversationMap/>);
