// Evaluation only. Use a new output folder; never fit or tune on these rows.
import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {createRequire} from "node:module";
import {readFileSync,writeFileSync,existsSync} from "node:fs";
import {resolve} from "node:path";
import {isDeepStrictEqual as eq} from "node:util";
import {build} from "esbuild";
import {runtime} from "./map-runtime.mjs";
import {prepare,adapt,guarded,agree} from "./bridge.mjs";
import {replay} from "../conversation-eval/replay.mjs";

const [dir,model,heads]=process.argv.slice(2);
const output=resolve(dir,"holdout.json");
assert(!existsSync(output),"Use an empty result directory");
const app=await runtime(dir);
const outfile=resolve(dir,"evaluation.cjs");
const source="tools/conversation-eval/v3-holdout.ts";
await build({entryPoints:[source],outfile,bundle:true,platform:"node",format:"cjs"});
const {holdoutV3:rows}=createRequire(import.meta.url)(outfile);
assert.equal(rows.length,100);
assert.equal(new Set(rows.map(r=>r.id)).size,100);
assert(rows.every(r=>r.split==="holdout"));
const weights=[42,17,73].map(seed=>resolve(heads,"head-"+seed+"-plus.pt"));
const sha=path=>createHash("sha256").update(readFileSync(path)).digest("hex");
const hashes=[source,...weights].map(sha);
const prepared=rows.map(({text,base})=>prepare(app,text,base));
const {runs,seconds}=JSON.parse(execFileSync("python",
  ["tools/bert-data/predict.py",model,...weights],
  {input:JSON.stringify(prepared.map(p=>p.input)),encoding:"utf8"}));
assert(runs.length===3 && runs.every(r=>r.length===100));
const arms=["baseline","hybrid","guarded","agreement"];
async function evaluate(row,edit) {
  const {base,history,expected:e}=row;
  const {answer:a,localPurpose:purpose}=edit.route==="confirm"
    ? {answer:{conditions:base,clarify:"adapter",view:"clarificationCard",value:null}}
    : await replay(app,{base,history,text:edit.text},
        body=>app.localConditionReply(app.turn.parse(body)),false,{enabled:true});
  const exact=eq(a.conditions,e.conditions);
  const correct=eq(a,e) && (!!e.clarify || purpose===row.intent);
  return {route:edit.route,reason:edit.reason,purpose,answer:a,correct,exact,
    wrongMap:!exact && !eq(a.conditions,base),
    stale:!exact && eq(a.conditions,base) && !a.clarify,
    unnecessary:!e.clarify && !!a.clarify,missed:!!e.clarify && !a.clarify};
}
const observations=[];
for(const [i,row] of rows.entries()){
  const {text,base,id,category,expected,intent}=row;
  const p=prepared[i],votes=runs.map(run=>run[i]);
  const edits={baseline:{route:"rules",text},hybrid:adapt(text,base,p,votes[0]),
    guarded:guarded(text,base,p,votes[0]),agreement:agree(text,base,p,votes)};
  const record={id,category,expected,intent,base};
  for(const key of arms) record[key]=await evaluate(row,edits[key]);
  observations.push(record);
}
const summary={};
for(const key of arms) {
  const count=fn=>observations.filter(r=>fn(r[key],r)).length;
  summary[key]={
    ...Object.fromEntries(["correct","exact","wrongMap","stale","unnecessary","missed"].map(k=>[k,count(a=>a[k])])),
    changed:count((a,r)=>!eq(a.answer,r.baseline.answer)||a.purpose!==r.baseline.purpose),
    routes:Object.fromEntries(["rules","clear","scope","select","confirm"].map(k=>[k,count(a=>a.route===k)])),
  };
}
writeFileSync(output,JSON.stringify({hashes,seconds,summary,observations},null,2),{flag:"wx"});
console.log(summary);
