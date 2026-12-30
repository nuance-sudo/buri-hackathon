import { readFileSync, mkdirSync, writeFileSync, appendFileSync } from "node:fs";
import { build } from "esbuild";
import { connect } from "../assist-v1/decide.mjs";
import { dialogues } from "../dialogue/dataset.mjs";
import { createRouter } from "./router.mjs";
import { chooseRoute } from "../../../dist/conversation/assist-c.js";
import { decisionBody,directLimits } from "../../../dist/conversation/direct/request-size.mjs";

const [mode,split,out]=process.argv.slice(2);
const live=mode==="live";
if(!["offline","live"].includes(mode)||!["events","calibration","holdout","dialogue"].includes(split)||!out)
  throw Error("run.mjs offline|live events|calibration|holdout|dialogue NEW_DIRECTORY");
const read=name=>readFileSync(new URL(name,import.meta.url),"utf8");
const docs=JSON.parse(read("docs.json")).map(([name,...aliases],i)=>({name,aliases,
  kind:i<20||i>=59?"event":i<47?"observation_point":i<57?"venue":"area"}));
async function dataset() {
  if(split==="events") return read("cases.tsv").trim().split("\n").map((line,i)=>{
    const [group,key,text]=line.split("\t");
    const id=i+1;
    const operation=[1,6,27,29,31,32,33,50,56,58,68,71,74].includes(id)?"normal":
      [7,30].includes(id)?undefined:id===49?"compare":id===51?"clarify":"search";
    return {id,group,input:{text,current:[49,50,56].includes(id)?"map":"none"},
      want:key==="-"?[]:key.split(",").map(Number),operation};
  });
  if(split==="dialogue") return dialogues().filter(d=>d.split==="dev").flatMap(d=>d.turns.flatMap((t,i)=>{
    if(t.input.type!=="say") return [];
    const prev=i ? d.turns[i-1].expected.state : d.initial;
    const action=t.expected.action;
    const operation=action==="clarify"?"clarify":action==="explain"?"explore":
      ["places","dates","hours"].includes(action)?"compare":t.expected.state.forecast?"forecast":"normal";
    return [{id:t.id,group:d.category,input:{text:t.input.text,current:prev.sites.length>1?"pair":"map"},operation}];
  }));
  const result=await build({entryPoints:["tools/conversation-eval/v3.ts"],bundle:true,platform:"node",format:"esm",write:false});
  const data=await import("data:text/javascript;base64,"+Buffer.from(result.outputFiles[0].contents).toString("base64"));
  data.validateV3();
  return data.examples.filter(r=>r.split===split).map(r=>({
    id:r.id,group:r.intent,input:{text:r.text,current:r.base.site.includes(",")?"pair":"map"},
    operation:r.intent==="clarify" || r.intent==="derive.proportion"?"clarify":r.intent==="explain.result"?"explore":
      r.intent.startsWith("compare.")?"compare":r.expected.conditions.forecast?"forecast":"normal",
  }));
}
const cases=await dataset();
// Fixed request for every item, independent of its label. Offline scores retrieval only.
const fixed={operation:"search",target:"unknown",context:"new",knowledgeSearch:"required"};
async function mock(input,questions) {
  if (questions.length!==4 || Buffer.byteLength(decisionBody(input,questions))>directLimits.bytes)
    throw Error("Unexpected Decisions request");
  return Object.fromEntries(questions.map(q=>[q.name,{choice:fixed[q.name]}]));
}
for(const c of cases) await chooseRoute(c.input,mock);
const manifest={mode,split,cases:cases.length,plannedCalls:live?cases.length:0,complete:false};
mkdirSync(out);
const save=()=>writeFileSync(out+"/manifest.json",JSON.stringify(manifest,null,2));
save();
const router=await createRouter(process.env.DUCKDB_FTS);
let conn;
try {
  conn=live?await connect(manifest):undefined;
  if(live && Math.ceil(manifest.perCallJPY*1e6)*manifest.plannedCalls>Math.floor(manifest.limitJPY*1e6))
    throw Error("Insufficient evaluation budget");
  for(const c of cases) {
    const signal=AbortSignal.timeout(15000);
    const decide=conn?conn.createDirectDecider(conn.config,conn.arn,signal,async()=>conn.budget.reserve("decide"),()=>{}):mock;
    const row=await router.run(c.input,docs,decide,signal);
    appendFileSync(out+"/rows.jsonl",JSON.stringify({...c,...row,visible:row.ids.filter(i=>docs[i].kind===row.route.target)})+"\n");
  }
  manifest.complete=true;
} finally {
  if(conn) manifest.usage=conn.budget.usage();
  save(); router.close();
}
console.log(manifest);
