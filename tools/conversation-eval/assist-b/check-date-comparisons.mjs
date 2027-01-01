// Offline. No layout replies are supplied: any request is a failure.
import assert from "node:assert/strict";
import { panel } from "./browser.mjs";

await panel(async probe => {
  async function check(q,baseline=23) {
    const result = await probe({id:"dates",base:{comparison:true,baseline},q},[],"C");
    assert.deepEqual(result.calls,[],q);
    assert.equal(result.hasB,false,q);
    return result;
  }
  const explicit = "北口中央の2026年12月30日と12月23日を比較";
  for (const q of ["先週との違いは","先週との比較","北口中央の先週との比較",explicit,
                   "北口中央の12月23日と2026年12月30日を比較","前日との比較"]) {
    const prev = q === "前日との比較";
    const t = await check(q);
    assert.equal(t.maps.length,1,q);
    assert.deepEqual(t.maps[0].places,["04"]);
    assert.equal(t.maps[0].time,"5-23");
    assert.deepEqual([...t.maps[0].days].sort(),[prev?"2026-12-29":"2026-12-23","2026-12-30"]);
    assert.match(t.daily,prev ? /前日との比較.*\+19件\+3\.4%/s : /前週比.*\+133件\+30\.4%/s);
  }
  for (const q of [explicit,"先週との比較"]) {
    const t = await check(q,"absent");
    assert.deepEqual(t.maps,[]);
    assert.match(t.warning,/2026-12-23/);
  }
  const pair = await check("北口中央と地下道南口の12/23と12/30を比較");
  assert.deepEqual(pair.maps[0].places,["04","08"]);
  assert.equal(pair.daily.match(/\+133件/g)?.length,2);
  const zero = await check(explicit,0);
  assert.match(zero.daily,/\+570件/);
  assert.doesNotMatch(zero.daily,/%/);
  assert.match((await check(explicit,null)).daily,/比較不可/);
  for (const q of ["12/23と12/29","2026/12/23と2026/12/29と2026/12/30"]) {
    const t = await check(q);
    assert.match(t.daily,/日別の比較/,q);
    assert.doesNotMatch(t.daily,/増減|前週比/);
  }
}, {answerability:true,responses:false});
