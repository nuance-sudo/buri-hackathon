// Compare the original and opt-in C in the same offline browser harness.
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { isDeepStrictEqual } from "node:util";
import { panel } from "./browser.mjs";
import { mock } from "./mock.mjs";

const out = process.argv[2];
assert(out, "check-gate.mjs NEW_OUTPUT.json");
const sets = ["answerability","gate-control","gate-heldout"];
const cases = sets.flatMap(set => readFileSync(new URL(set+".jsonl",import.meta.url),"utf8")
  .trim().split("\n").map(line => ({set,...JSON.parse(line)})));
assert.equal(new Set(cases.map(c=>c.id)).size,58);
const canApply = c => c.expected === "direct" || c.expected === "localMap";
// Recheck the single-input subset of the B corpus in C. Only compare automatic
// updates to B's reference maps. Cases awaiting a layout are unscored.
const legacy = readFileSync(new URL("cases.jsonl",import.meta.url),"utf8").trim().split("\n").map(JSON.parse)
  .filter(c=>c.id.startsWith("B") && !c.injected && !/[［→⇒]/.test(c.q) && c.requests.length<=1)
  .map(({id,base,q,maps,check})=>({id,base,text:q,maps,check}));
assert.equal(legacy.length,56);
const report = {mode:"offline",modelCalls:0,summary:{},scenarios:[],cases,legacy};

for (const arm of ["before","after"]) {
  const trial = arm === "after";
  await panel(async (probe,browser) => {
    report.browser = browser;
    for (const c of cases) {
      const {id,base,text} = c;
      const request = {assistB:true,phase:"submit",text,current:base==="pair"?"compare":"none",multiple:false,
        ...(trial && {context:{selection:{places:base==="pair"?["マルート前","地下道南口"]:[],dates:["2026-12-25"],from:5,to:23,attribute:"全体"}},answerability:true,responses:"include_clarify"})};
      // Only observe whether C requested a layout. Do not score a mock as a model answer.
      const reply = {...mock("n"),...(trial && {answerability:"clarify"})};
      const t = await probe({id,base,q:text},[{request,reply}],"C");
      assert(!t.drift && !t.missing && t.calls.length+t.maps.length<=1 && !t.ui.flat().includes("再試行"),id);
      const path = t.calls.length ? "decisions" : t.maps.length ? "localMap" : "localHold";
      c[arm] = {path,map:t.maps[0]??null,warning:t.calls.length?null:t.warning??null};
      if (trial && canApply(c) && c.before.map && c.after.map) assert.deepEqual(c.after.map,c.before.map,id);
    }
    for (const c of legacy) {
      const reply = {...mock("n"),...(trial && {answerability:"clarify"})};
      const t = await probe({id:c.id,base:c.base,q:c.text},[{reply}],"C");
      assert(!t.drift && !t.missing && t.calls.length+t.maps.length<=1 && !t.ui.flat().includes("再試行"),c.id);
      assert(t.calls.every(call=>!!call.answerability===trial));
      const path = t.calls.length ? "decisions" : t.maps.length ? "localMap" : "localHold";
      c[arm] = {path,map:t.maps[0]??null,wrong:!!t.maps.length && !isDeepStrictEqual(t.maps,c.maps)};
    }
    (report.summary.legacy??={})[arm] = {n:legacy.length,requests:legacy.filter(c=>c[arm].path==="decisions").length,
      applied:legacy.filter(c=>c[arm].map).length,wrongMap:legacy.filter(c=>c[arm].wrong).map(c=>c.id)};
    if (!trial) return;
    // Simulate even a misleading ready/direct. Check both auto-apply and manual confirmation.
    async function simulate(id,code,route,suffix="",expectedCalls=1) {
      const {base,text} = cases.find(c=>c.id===id);
      const reply = {...mock(code),...(route && {answerability:route})};
      const t = await probe({id,base,q:text+suffix},[{reply}],"C");
      assert(!t.drift && !t.missing && t.calls.length===expectedCalls,id);
      assert(t.calls.every(call=>call.answerability===true),id);
      const ui = t.ui.at(-1)??[];
      assert.equal(ui.includes("再試行"),!route,id);
      if (!suffix.includes("夕方")) assert.deepEqual(t.maps,[],id);
      report.scenarios.push({id,code,route:route??null,suffix,calls:t.calls.length,ui,warning:t.warning,maps:t.maps});
      return {...t,controls:ui};
    }
    assert((await simulate("Q07","c","direct"," ⇒ ［Enter］")).controls.includes("時間"));
    const picked = await simulate("Q07","cT","clarify"," ⇒ ［夕方を選択］");
    const evening = cases.find(c=>c.id==="Q06").after.map;
    assert.equal(evening.time,"16-18");
    assert.deepEqual(picked.maps,[evening]);
    for (const [id,code] of [["Q15","p"],["Q16","r"],["Q17","p"]])
      assert.match((await simulate(id,code,"direct"," ⇒ ［Enter］")).warning,/追加の集計/);
    assert.match((await simulate("Q20","s","direct"," ⇒ ［Enter］",0)).warning,/延べ通過数/);
    assert.match((await simulate("Q05","r","reasoning")).warning,/追加の集計/);
    assert.match((await simulate("Q05","r","unsupported")).warning,/延べ通過数/);
    assert((await simulate("Q05","r","clarify")).controls.includes("確認"));
    await simulate("Q05","r",undefined);
    // Exercise the UI with a generated plan, separate from the gate measurements.
    const caption = "観測した通過数を比較します。";
    const analysis = async (id,generation,suffix="") => {
      const {base,text} = cases.find(c=>c.id===id);
      const reply = {...mock("s"),answerability:"reasoning",generation};
      const t = await probe({id,base,q:text+suffix},[{reply}],"C");
      assert(!t.drift && !t.missing && t.calls.length===1 && t.calls[0].responses,id);
      assert.deepEqual(t.maps,[],id);
      return t;
    };
    const operations = {Q05:"rank",Q14:"peak",Q15:"peak",Q16:"week_gain",Q17:"min_gap",Q18:"above"};
    for (const [id,operation] of Object.entries(operations)) {
      const plan = {operation,text:caption,view:id==="Q05"?"table":"bars",threshold:operation==="above"?1000:null};
      const t = await analysis(id,{plan});
      assert(t.insight?.text.includes(caption),id+" "+t.warning);
      assert(t.insight.summary.includes("件"),id);
      if (id === "Q05") assert.equal(t.insight.view,"table");
      if (id === "Q17") {
        assert.equal(t.insight.rows,3);
        const expanded = await analysis(id,{plan}," ⇒ ［分析を表に］ ⇒ ［分析を展開］ ⇒ ［Enter］");
        assert.equal(expanded.insight.view,"table");
        assert.equal(expanded.insight.rows,19);
        assert.equal(expanded.insight.summary,t.insight.summary);
        const cleared = await analysis(id,{plan}," ⇒ ［全削除］");
        assert.equal(cleared.insight,null);
      }
    }
    for (const error of ["limit","unavailable"]) {
      const t = await analysis("Q17",{error});
      assert(!t.insight && t.warning?.includes("追加分析"));
    }
    for (const [base,q,operation] of [
      ["home","仕事帰りの人が多そうな時間帯","peak"],
      ["pair",cases.find(c=>c.id==="Q17").text,"min_gap"],
    ]) {
      const plan = {operation,text:caption,view:"bars",threshold:null};
      const reply = {...mock("pLT"),answerability:"clarify",generation:{plan}};
      const t = await probe({id:operation,base,q},[{reply}],"C");
      assert.equal(t.calls[0]?.responses,"include_clarify");
      assert(t.insight?.text.includes(operation==="peak"?"17〜20時台":"地点間の差"),q+" "+t.warning);
      assert.deepEqual(t.maps,[]);
    }
    for (const generation of [{plan:{operation:"clarify",text:"何時ごろですか？",view:"bars",threshold:null}},
      {error:"limit"},{error:"unavailable"}]) {
      const reply = {...mock("cT"),answerability:"clarify",generation};
      const q = cases.find(c=>c.id==="Q07").text+" ⇒ ［夕方を選択］";
      const t = await probe({id:"fallback",base:"home",q},[{reply}],"C");
      assert.deepEqual(t.maps,[evening]);
    }
    const q = "通行量が多かった順に見せて";
    const ranking = await probe({id:"rank",base:"home",q},[{reply:{...mock("r"),answerability:"direct"}}],"C");
    assert.equal(ranking.calls.length,1);
    assert.equal(ranking.maps.length,1);
    assert.equal(ranking.maps[0].view,"rank");
    for (const route of ["clarify","unsupported","reasoning"]) {
      const t = await probe({id:route,base:"home",q:q+" ⇒ ［Enter］"},[{reply:{...mock("r"),answerability:route}}],"C");
      assert(!t.drift && !t.missing && !t.ui.flat().includes("再試行") && t.calls.length===1,route);
      assert.deepEqual(t.maps,[],route);
    }
  },{answerability:trial});
  for (const set of sets) {
    const rows = cases.filter(c=>c.set===set);
    const ids = f => rows.filter(f).map(c=>c.id);
    const s = (report.summary[set]??={});
    s[arm] = {n:rows.length,expectedLocal:rows.filter(canApply).length,
      directApplied:rows.filter(c=>canApply(c)&&c[arm].map).length,
      unexpectedLocalMap:ids(c=>!canApply(c)&&c[arm].map),directMissed:ids(c=>canApply(c)&&!c[arm].map),
      requests:rows.filter(c=>c[arm].path==="decisions").length,
      localHolds:rows.filter(c=>c[arm].path==="localHold").length};
  }
}
console.log(JSON.stringify(report.summary,null,2));
writeFileSync(out,JSON.stringify(report,null,2)+"\n",{flag:"wx"});
