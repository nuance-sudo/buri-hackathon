import test from "node:test";
import assert from "node:assert/strict";
import { rows, fields, intents, mask } from "./generate.mjs";
import { ageGroups, ageResult } from "./age.mjs";

const data = rows();
const lookup = raw => data.find(r => r.audit.raw === raw);
test("deterministic disjoint families and masked texts", () => {
  assert.deepEqual(rows(), data);
  for (const key of [r => r.family, r => r.input.masked]) {
    const train = new Set(data.filter(r => r.split === "train").map(key));
    for (const r of data.filter(r => r.split === "dev")) assert(!train.has(key(r)));
  }
  for (const split of ["train","dev"]) {
    assert.deepEqual(new Set(data.filter(r => r.split === split).map(r => r.target.intent)), new Set(intents));
  }
});
test("nine operations, all selected IDs resolve, raw text round trips", () => {
  assert.equal(fields.length,9);
  for (const {input,target,audit} of data) {
    assert.deepEqual(Object.keys(target.operations),fields);
    let text = input.masked;
    for (const c of audit.candidates) text = text.replace(c.token,c.value);
    assert.equal(text,audit.raw);
    for (const [field, ids] of Object.entries(target.selected)) {
      assert.equal(target.operations[field],"SET");
      for (const id of ids) assert(audit.candidates.some(c => c.field === field && c.index === id));
    }
    if (target.selected.age) assert(ageGroups(audit.candidates,target.selected.age,target.ageMode));
  }
});
test("sex negation, clearing and unsupported intersections", () => {
  const op = text => lookup(text).target.operations;
  assert.equal(op("性別の指定を外して").sex,"CLEAR");
  assert.equal(op("性別の指定を外さないで").sex,"KEEP");
  const both = op("性別は維持したいので時間の指定だけ消して");
  assert.equal(both.sex,"KEEP");
  assert.equal(both.time,"CLEAR");
  assert.equal(lookup("20代の女性に絞って").audit.check,"unsupported-cross-tab");
  assert.deepEqual(lookup("女性じゃなくて男性にして").target.selected.sex,[2]);
});
test("UTF-16 positions, per-field order, overlap rejection", () => {
  const a = {field:"age", start:2, end:5};
  const b = {field:"sex", start:6, end:8};
  assert.equal(mask("📍20代の女性",[b,a]).masked,"📍[AGE_1]の[SEX_1]");
  assert.throws(() => mask("📍20代の女性",[a,a]));
});
test("conversation state disambiguates identical replies", () => {
  const replies = data.filter(r => r.input.masked === "なら[TIME_1]で");
  assert.deepEqual(replies.map(r => r.target.intent),["read.value","compare.difference"]);
  assert.notEqual(replies[0].input.context,replies[1].input.context);
});
test("same SET, distinct selections and inclusive aggregation", () => {
  const day = {status:"ok",counts:[0,1,11,17,23,0,0,0]};
  function run(text, source=day) {
    const {audit,target} = lookup(text);
    return ageResult(source,audit.candidates,target.selected.age,target.ageMode);
  }
  assert.equal(run("20代から30代の通行量"),28);
  assert.equal(run("20代から30代に変更"),17);
  assert.equal(run("20代から40代までの通過数"),51);
  assert.equal(run("20代と40代を合わせて"),34);
  assert.deepEqual(run("20代と40代の人数差"),[11,23]);
  assert.equal(run("20代から30代の通行量",{...day,status:"missing"}),null);
  assert.equal(run("20代から30代の通行量",{...day,counts:[0,0,11]}),null);
});
test("unsupported and inverted endpoints fail closed", () => {
  const cs = ["60代","20代","70代","70歳以上"].map((value,i)=>({field:"age",index:i+1,value}));
  assert.equal(ageGroups(cs,[1,2],"range"),null);
  assert.equal(ageGroups(cs,[1,3],"range"),null);
  assert.deepEqual(ageGroups(cs,[1,4],"range"),[60,70]);
});

test("paired pilot sizes and both directions of repair", () => {
  for (const [split,n] of [["train",500],["dev",102]]) {
    const part = data.filter(r => r.split === split);
    assert.equal(part.length,n);
    for (const field of ["sex","time","age"]) {
      const choices = part.filter(r => r.input.masked.includes("["+field.toUpperCase()+"_2]"))
        .map(r => r.target.selected[field]?.join(","));
      assert(choices.includes("1") && choices.includes("2"));
    }
  }
});

test("revised training replaces 195 rows, balances position, leaves evaluation untouched", () => {
  const revised = rows(true);
  const evaluation = rows => rows.filter(r => r.split !== "train");
  assert.deepEqual(evaluation(revised),evaluation(data));
  assert.equal(revised.filter(r => r.split === "probe").length,60);
  const train = revised.filter(r => r.split === "train");
  assert.equal(train.length,500);
  assert.equal(train.filter(r => r.id.startsWith("revised-")).length,195);
  const held = new Set(evaluation(data).map(r => r.input.masked));
  for (const r of train) {
    assert(!held.has(r.input.masked));
    if (r.target.selected.age)
      assert(ageGroups(r.audit.candidates,r.target.selected.age,r.target.ageMode));
  }
  for (const field of ["age","sex","time"]) {
    const choices = train.filter(r => r.input.masked.includes("["+field.toUpperCase()+"_2]"))
      .map(r => r.target.selected[field]?.join(","));
    const n = field === "age" ? 18 : 15;
    for (const id of ["1","2"]) assert.equal(choices.filter(x => x === id).length,n);
  }
});
