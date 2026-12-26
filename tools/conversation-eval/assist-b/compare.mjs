// Replay only recorded, single-request cases. No provider or AWS access.
import { readFileSync } from "node:fs";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { isDeepStrictEqual as same } from "node:util";
import { panel } from "./browser.mjs";
import { layoutReply } from "../../../dist/conversation/assist-b.js";

const source = readFileSync(new URL("./cases.jsonl",import.meta.url),"utf8");
const {summary,details} = JSON.parse(readFileSync(process.argv[2],"utf8"));
assert.equal(summary.mode,"live");
assert.equal(summary.split,"tune");
assert.equal(summary.dataset,createHash("sha256").update(source).digest("hex"));
const cases = source.trim().split("\n").map(JSON.parse).filter(c=>c.id.startsWith("T")&&!c.injected&&c.requests.length===1);
assert.equal(cases.length,18);
await panel(async probe=>{
  for (const mode of ["local","B","C"]) {
    const failed=[],wrongMap=[],requests=[];
    let updated=0;
    for(const c of cases) {
      const trials=details.filter(r=>r.id===c.id && r.trial>0);
      assert.deepEqual(trials.map(r=>r.trial).sort(),[1,2,3]);
      assert(trials.every(r=>same(r.decisions,trials[0].decisions)), "Expected identical replies for "+c.id);
      const reply=layoutReply.parse(trials[0].decisions[0]);
      const t=await probe(c,[{request:c.requests[0],reply}],mode);
      assert(!t.drift && !t.missing && t.calls.length<=1,c.id);
      if (t.calls.length) requests.push(c.id);
      const ui=new Set(t.ui.flat());
      const correct=same(t.maps,c.maps);
      if (t.maps.length && !correct) wrongMap.push(c.id);
      if (t.maps.length && correct) updated++;
      if (!correct || c.need.some(k=>!ui.has(k)) || (c.action==="保留"&&t.stage!=="draft")) failed.push(c.id);
    }
    console.log(JSON.stringify({mode,passed:cases.length-failed.length,updated,failed,wrongMap,requests}));
  }
});
