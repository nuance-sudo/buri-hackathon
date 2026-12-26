import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { chooseLayout } from "../../../dist/conversation/assist-b.js";
import { decisionBody, directLimits } from "../../../dist/conversation/direct/request-size.mjs";
import { connect } from "../assist-v1/decide.mjs";
import { mock } from "./mock.mjs";
import { panel } from "./browser.mjs";

const [mode,split,out] = process.argv.slice(2);
assert(["offline","live"].includes(mode) && ["tune","final"].includes(split) && out,
  "run.mjs offline|live tune|final NEW_DIRECTORY");
const live = mode==="live";
const dir = "tools/conversation-eval/assist-b/";
const sha = data => createHash("sha256").update(data).digest("hex");
const source = readFileSync(dir+"cases.jsonl","utf8");
assert.equal(sha(source),"402e59903ad999349d925e96a29a9901728a42833a4a8bb2a533092600fb03a5");
const cases = source.trim().split("\n").map(JSON.parse).filter(c=>c.id.startsWith(split==="tune"?"T":"B"));
const eligible = c => !c.injected && c.requests.length>0;
const bodies=[];
for (const c of cases) {
  assert.equal(c.requests.length,c.mock.length);
  for (const [i,req] of c.requests.entries()) {
    await chooseLayout(req,async(input,questions)=>{
      const body=decisionBody(input,questions);
      assert.equal(questions.length,8);
      assert(Buffer.byteLength(body)<=directLimits.bytes);
      if (eligible(c)) bodies.push(body);
      const sim=mock(c.mock[i]);
      return Object.fromEntries(questions.map(q=>[q.name,{choice:sim[q.name]}]));
    });
  }
}
const hashes = Object.fromEntries(["src/conversation/assist-b.ts","apps/web/src/conversation/AssistPanel.tsx",
  "apps/web/src/conversation/assist-draft.ts","apps/web/src/conversation/use-assist-layout.ts",
  ...["run.mjs","browser.mjs","panel.jsx","score_b.py","mock.mjs"].map(f=>dir+f)].map(f=>[f,sha(readFileSync(f))]));
const manifest={mode,split,model:"gpt-6-luna",dataset:sha(source),hashes,requestSHA:sha(JSON.stringify(bodies)),
  cases:cases.length,modelCases:cases.filter(eligible).length,plannedCalls:3*bodies.length,
  questionsPerCall:8,calls:0,reservedJPY:0,complete:false};
console.log({mode,split,cases:cases.length,modelCases:manifest.modelCases,liveCalls:manifest.plannedCalls});
const python=process.env.STICKLER_PYTHON || "python3";
execFileSync(python,["-c","import sys; sys.path.insert(0,'tools/stickler'); import score"]);
mkdirSync(out);
const save=()=>writeFileSync(join(out,"manifest.json"),JSON.stringify(manifest,null,2));
const record=(name,obj)=>appendFileSync(join(out,name+".jsonl"),JSON.stringify(obj)+"\n");
save();
async function measure(conn,request,id,trial,index) {
  const {budget,config,arn,createDirectDecider}=conn;
  const decide=createDirectDecider(config,arn,AbortSignal.timeout(15000),
    async()=>budget.reserve("decide"),()=>{});
  const row={id,trial,index};
  const start=performance.now();
  try {
    row.reply=await chooseLayout(request,decide);
    return {request,reply:row.reply};
  } catch {
    row.failed=true;
    throw Error("Decisions stopped at "+id+" trial "+trial+". No automatic retry.");
  } finally {
    row.elapsedMs=Math.round(performance.now()-start);
    manifest.calls=budget.usage().calls.decide;
    manifest.reservedJPY=budget.usage().reservedJPY;
    record("calls",row); save();
  }
}

await panel(async (probe,version)=>{
  manifest.browser=version;
  // Always exercise Chromium and the actual controls before opening an AWS connection.
  for (const c of cases) {
    const scripted=c.requests.map((request,i)=>({request,reply:mock(c.mock[i])}));
    const trace=await probe(c,scripted);
    assert.deepEqual(trace.calls,c.requests,c.id+" request sequence");
    assert(!trace.drift,c.id);
    record("observations",{id:c.id,trial:0,trace});
  }
  if (!live) return;
  const conn=await connect(manifest);
  save();
  if (Math.ceil(manifest.perCallJPY*1e6)*manifest.plannedCalls > Math.floor(manifest.limitJPY*1e6))
    throw Error("Insufficient approved budget for this split");
  for(let trial=1;trial<=3;trial++) {
    for (const c of cases.filter(eligible)) {
      const answers=[];
      for (const [i,req] of c.requests.entries()) answers.push(await measure(conn,req,c.id,trial,i));
      const trace=await probe(c,answers);
      record("observations",{id:c.id,trial,trace,replies:answers.map(a=>a.reply)});
    }
  }
  assert.equal(manifest.calls,manifest.plannedCalls);
});
manifest.complete=true; save();
execFileSync(python,[dir+"score_b.py",out],{stdio:"inherit"});
