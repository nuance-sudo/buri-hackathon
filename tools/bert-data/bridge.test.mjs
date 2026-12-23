import test from "node:test";
import assert from "node:assert/strict";
import {prepare,guarded,agree} from "./bridge.mjs";

const app={aliases:["南口","南口ロータリー"],TOKEN:/\d+月\d+日/g};
const base={age:8};
const run=(text,p={})=>guarded(text,base,prepare(app,text,base),p);

test("longest alias, date, attributes and ordinal clocks",()=>{
  const {input,candidates}=prepare(app,"南口ロータリーで6月6日の女性、13時じゃなくて14時",base);
  assert.equal(input.masked,"[PLACE_1]で[DATE_1]の[SEX_1]、[TIME_1]じゃなくて[TIME_2]");
  assert.equal(input.context,"sex-active");
  assert.equal(candidates.at(-1).value,"14時");
});
test("protect kept conditions even if model clears both",()=>{
  const p={intent:"read.value",operations:{time:"CLEAR",sex:"CLEAR"}};
  assert.equal(run("性別の条件は解除しないで、時間だけ外して",p).text,"時間を解除");
  assert.equal(run("性別の方だけ解除、時間の方はそのまま",p).text,"性別を解除");
  assert.equal(run("性別の絞り込みをやめたくない",p).text,"そのまま");
  assert.equal(run("年代だけ解除",p).route,"confirm");
});
test("restore only supplied candidates and keep comparisons",()=>{
  const p={intent:"read.value",operations:{time:"SET"},selected:{time:[2]}};
  assert.equal(run("14時じゃなくて16時にして",p).text,"16時にして");
  assert.equal(run("14時と16時は何人違う？",p).route,"rules");
  assert.equal(run("14時か16時で迷ってる",p).route,"confirm");
  assert.equal(run("14時じゃなくて16時にして",{...p,selected:{time:[3]}}).route,"confirm");
});
test("never collapse a range or cross-tab to a single group",()=>{
  assert.equal(run("20代から30代の通行量",{}).route,"confirm");
  assert.equal(run("女性の30代",{}).route,"confirm");
});
test("disagreement preserves the old selection",()=>{
  const text="女性と言ったけど男性に訂正";
  const choices=[1,2,2].map(id=>({intent:"read.value",operations:{sex:"SET"},selected:{sex:[id]}}));
  assert.equal(agree(text,base,prepare(app,text,base),choices).reason,"disagreement");
});
