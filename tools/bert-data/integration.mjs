import {execFileSync} from "node:child_process";
import {writeFileSync,readFileSync} from "node:fs";
import {join} from "node:path";
import {isDeepStrictEqual as eq} from "node:util";
import {replay} from "../conversation-eval/replay.mjs";
import {prepare,adapt,guarded,agree} from "./bridge.mjs";
import {runtime} from "./map-runtime.mjs";
import {trials,extraTrials} from "./trials.mjs";

const [dir,model,...weights] = process.argv.slice(2);
const app = await runtime(dir);
const examples = [...app.calibration,...trials(),...extraTrials()];
const probes = ["dev","probe"].flatMap(split=>readFileSync(join(dir,split+".jsonl"),"utf8")
  .trim().split("\n").map(JSON.parse));
const prepared = examples.map(row=>prepare(app,row.text,row.base));
const raw = probes.map(r=>prepare(app,r.audit.raw,{}));
const inputs = [...prepared.map(r=>r.input),...raw.map((r,i)=>({...r.input,context:probes[i].input.context}))];
const {runs,seconds} = JSON.parse(execFileSync("python",
  ["tools/bert-data/predict.py",model,...weights],{input:JSON.stringify(inputs),encoding:"utf8"}));
console.log("batch seconds",seconds);
const [predictions] = runs;
const audit = probes.map((r,i)=>({id:r.id,raw:r.audit.raw,masked:raw[i].input.masked,
  same:raw[i].input.masked===r.input.masked,exact:eq(predictions[examples.length+i],r.target)}));
for (const split of ["dev","probe"]) {
  const rows=audit.filter(r=>r.id.startsWith(split+"-"));
  console.log(split,rows.length,"mask",rows.filter(r=>r.same).length,"exact",rows.filter(r=>r.exact).length);
}
writeFileSync(join(dir,"mask-audit.json"),JSON.stringify(audit,null,2));
async function run(row, edit) {
  const {base,expected:e}=row;
  const extra=!row.id.startsWith("cal-");
  const {answer:a,localPurpose} = edit.route==="confirm"
    ? {answer:{conditions:base,clarify:"adapter",view:"clarificationCard",value:null}}
    : await replay(app,{text:edit.text,history:row.history,base},
        body=>app.localConditionReply(app.turn.parse(body)),false,{enabled:true});
  const rightMap=eq(e.conditions,a.conditions);
  const correct=extra ? rightMap && (e.clarify?!!a.clarify:
    !a.clarify && a.value===e.value && a.operation===e.operation && a.view==="summary")
    : eq(e,a) && (!!e.clarify || localPurpose===row.intent);
  return {...edit,correct,wrongMap:!rightMap && !eq(a.conditions,base),
    unnecessary:!e.clarify && !!a.clarify,answer:a};
}
const results=[];
for (const [i,row] of examples.entries()) {
  const prediction=predictions[i];
  results.push({id:row.id,text:row.text,expected:row.expected,masked:prepared[i].input.masked,prediction,
    baseline:await run(row,{route:"rules",text:row.text}),
    agreement:await run(row,agree(row.text,row.base,prepared[i],runs.map(run=>run[i]))),
    guarded:await run(row,guarded(row.text,row.base,prepared[i],prediction)),
    hybrid:await run(row,adapt(row.text,row.base,prepared[i],prediction))});
}
for (const prefix of ["cal-","edit-","extra-"]) {
  const subset=results.filter(r=>r.id.startsWith(prefix));
  for (const arm of ["baseline","hybrid","guarded","agreement"]) {
    const rows=subset.map(r=>r[arm]);
    console.log(prefix,arm,rows.length,Object.fromEntries(["correct","wrongMap","unnecessary"]
      .map(k=>[k,rows.filter(r=>r[k]).length])),rows.filter(r=>r.route!=="rules").length);
  }
}
writeFileSync(join(dir,"map-results.json"),JSON.stringify(results,null,2));
