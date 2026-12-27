import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { chooseLayout } from "../../../dist/conversation/assist-b.js";
import { decisionBody, directLimits } from "../../../dist/conversation/direct/request-size.mjs";
import { connect } from "../assist-v1/decide.mjs";
import { panel } from "./browser.mjs";
import { mock } from "./mock.mjs";
import { action, chooseNine, labels } from "./answerability.mjs";

const [mode, out] = process.argv.slice(2);
assert(["offline","live"].includes(mode) && out, "check-answerability.mjs offline|live NEW_DIRECTORY");
const live = mode === "live";
const python = process.env.STICKLER_PYTHON || "python3";
const dir = "tools/conversation-eval/assist-b/";
const sha = data => createHash("sha256").update(data).digest("hex");
const source = readFileSync(dir+"answerability.jsonl","utf8");
assert.equal(sha(source),"086e28f69f0f4ad9cf9c8a977332467eb00b45ce2feafe44e580a2858d214988");
const cases = source.trim().split("\n").map(JSON.parse);
assert.equal(new Set(cases.map(c=>c.id)).size,24);
for (const k of labels) assert.equal(cases.filter(c=>c.expected===k).length,6);
execFileSync(python,["-c","import sys; sys.path.insert(0,'tools/stickler'); import score"]);
mkdirSync(out);
const save = (file, data) => writeFileSync(join(out,file),JSON.stringify(data,null,2)+"\n");
const manifest = {mode,model:"gpt-6-luna",dataset:sha(source),questionsPerCall:9,
  plannedCalls:live?cases.length:0,calls:0,complete:false};
const checkpoint = () => save("manifest.json",manifest);
checkpoint();

// Validate that neither the answer key nor additional state can reach the model.
const fixed = (code,route) => Object.fromEntries(Object.entries({...mock(code),answerability:route})
  .map(([name,choice])=>[name,{choice}]));
async function checkRequest(request) {
  let eight, body;
  const original = await chooseLayout(request,async (input,qs)=>{
    eight = qs;
    return fixed("s");
  });
  const sample = await chooseNine(request,async (input,qs)=>{
    assert.deepEqual(input,{text:request.text,current:request.current,multiple:false});
    assert.equal(qs.length,9);
    assert.deepEqual(qs.slice(0,8),eight);
    assert.equal(qs[8].name,"answerability");
    assert.deepEqual(qs[8].choices.map(c=>c.value),labels);
    body = decisionBody(input,qs);
    assert(Buffer.byteLength(body)<=directLimits.bytes);
    return fixed("s","direct");
  });
  assert.deepEqual(sample.layout,original);
  return body;
}

const batch = [];
const details = [];
await panel(async (probe,browser)=>{
  manifest.browser = browser;
  for (const {id,base,text} of cases) {
    const request = {assistB:true,phase:"submit",text,current:base==="pair"?"compare":"none",multiple:false};
    const sample = {id,base,q:text};
    // "none/select" prevents a synthetic choice from approving a map update.
    const scripted = [{request:{...request,context:{selection:{places:base==="pair"?["マルート前","地下道南口"]:[],dates:["2026-12-25"],from:5,to:23,attribute:"全体"}},answerability:true,responses:"include_clarify"},reply:{...mock("n"),answerability:"clarify"}}];
    const t = await probe(sample,scripted,"C");
    assert(!t.drift && !t.missing && t.calls.length<=1 && t.maps.length<=1,id);
    if (t.calls.length) {
      assert.deepEqual(t.calls,[scripted[0].request]);
      assert(!t.ui.flat().includes("再試行"),id);
      assert.equal(t.maps.length,0);
    }
    const path = t.calls.length ? "decisions" : t.maps.length ? "localMap" : "localHold";
    // Audit all 24 questions, including those hidden from Decisions by the current C gate.
    // Confirm B would send exactly the same input for each of those.
    if (!t.calls.length) {
      const b = await probe(sample,[{request,reply:mock("n")}],"B");
      assert.deepEqual(b.calls,[request],id);
      assert(!b.drift && !b.missing,id);
    }
    batch.push({id,request,body:await checkRequest(request)});
    details.push({id,path,map:t.maps[0]??null,warning:t.calls.length?null:t.warning??null});
  }
},{answerability:true});
manifest.requestSHA = sha(JSON.stringify(batch.map(b=>b.body)));
if (live) assert.equal(manifest.requestSHA,"62d201bccd82629a7848d68f032ca82b2aa6cd2dbf584a2cb34b0c37437eedba",
  "Request set changed. Review questions and inputs before a paid run.");
checkpoint();
const req = batch[0].request;
for (const [i,label] of labels.entries()) {
  let calls=0;
  const result = await chooseNine(req,async()=>{calls++; return fixed("s",label);});
  assert.equal(calls,1);
  assert.equal(action(result),["checkLayout","confirm","considerLLM","explainLimit"][i]);
}
for (const invalid of ["unknown",null,undefined])
  await assert.rejects(chooseNine(req,async()=>fixed("s",invalid)));
assert.equal(action({layout:mock("sT"),route:"direct"}),"confirm");
assert.equal(action({layout:mock("x"),route:"reasoning"}),"explainLimit");
assert.equal(action({layout:{...mock("s"),readiness:"partial"},route:"reasoning"}),"wait");
save("observations.json",details);
if (live) {
  const conn = await connect(manifest);
  const {budget,config,arn,createDirectDecider} = conn;
  checkpoint();
  assert(Math.ceil(manifest.perCallJPY*1e6)*batch.length<=Math.floor(manifest.limitJPY*1e6),
    "Insufficient budget for the full run");
  for (const {id,request,body} of batch) {
    const decide = createDirectDecider(config,arn,AbortSignal.timeout(15000),async()=>budget.reserve("decide"),()=>{});
    const start = performance.now();
    try {
      const result = await chooseNine(request,(input,qs)=>{
        assert.equal(decisionBody(input,qs),body);
        return decide(input,qs);
      });
      const record = {id,...result,action:action(result),ms:Math.round(performance.now()-start)};
      appendFileSync(join(out,"calls.jsonl"),JSON.stringify(record)+"\n");
    } catch {
      manifest.failedAt = id;
      throw Error("Stopped at "+id+"; no retry.");
    } finally {
      manifest.calls = budget.usage().calls.decide;
      manifest.reservedJPY = budget.usage().reservedJPY;
      checkpoint();
    }
  }
}
assert.equal(manifest.calls,manifest.plannedCalls);
manifest.complete=true;
checkpoint();
execFileSync(python,[dir+"score_answerability.py",out],{stdio:"inherit"});
