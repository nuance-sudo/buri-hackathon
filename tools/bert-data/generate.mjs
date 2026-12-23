import { revise } from "./revised.mjs";
import { probe } from "./probe.mjs";
import { expand } from "./expand.mjs";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

export const fields = "place date forecast time age metric baseline ratio sex".split(" ");
export const intents = "read.value read.series compare.difference compare.rate rank.order derive.proportion explain.result clarify".split(" ");
const values = {
  place: ["中央通り", "市民プラザ"], date: ["6月8日", "6月9日"],
  time: ["14時", "16時"], age: ["20代", "30代", "40代"], sex: ["女性", "男性"],
  ratio: ["12%", "25%"],
};

// Half-open UTF-16 offsets in the original utterance. Selection labels never
// enter this function. Production extractors must resolve overlapping spans first.
export function mask(text, spans) {
  const counts = new Map();
  const candidates = [];
  let cursor = 0, masked = "";
  assert(!/\[[A-Z]+_\d+\]/.test(text));
  for (const {field, start, end} of [...spans].sort((a,b) => a.start - b.start)) {
    assert(Object.hasOwn(values, field));
    assert(Number.isInteger(start) && Number.isInteger(end) &&
      cursor <= start && start < end && end <= text.length);
    const index = (counts.get(field) ?? 0) + 1;
    counts.set(field, index);
    const token = "[" + field.toUpperCase() + "_" + index + "]";
    masked += text.slice(cursor, start) + token;
    candidates.push({field, index, token, start, end, value: text.slice(start, end)});
    cursor = end;
  }
  return {masked: masked + text.slice(cursor), candidates};
}

// Templates specify gold spans e.g. {time1}. Occurrence numbers follow
// surface order, never the numeric suffix of the source value.
function render(template) {
  let raw = "", cursor = 0;
  const spans = [];
  for (const match of template.matchAll(/\{([a-z]+)([123])\}/g)) {
    const [, field, key] = match;
    raw += template.slice(cursor, match.index);
    const start = raw.length;
    raw += values[field][Number(key)-1];
    spans.push({field, start, end: raw.length});
    cursor = match.index + match[0].length;
  }
  raw += template.slice(cursor);
  assert(!/[{}]/.test(raw));
  return {raw, ...mask(raw, spans)};
}

export function rows(revised=false) {
  const data = [];
  const seen = new Set();
  function add(split, family, template, changes, intent = "read.value", context = "current", check = null, ageMode = null) {
    const {raw, masked, candidates} = render(template);
    const input = {masked, context};
    const key = JSON.stringify(input);
    assert(!seen.has(key), "duplicate input " + key);
    seen.add(key);
    assert(intents.includes(intent));
    const operations = Object.fromEntries(fields.map(field => [field, "KEEP"]));
    const selected = {};
    for (const [field, label] of Object.entries(changes)) {
      assert(fields.includes(field));
      if (Array.isArray(label)) {
        assert(label.length && new Set(label).size === label.length);
        for (const index of label)
          assert(candidates.some(c => c.field === field && c.index === index));
        selected[field] = label;
        operations[field] = "SET";
      } else {
        assert(["KEEP","CLEAR","UNKNOWN","SET"].includes(label));
        assert(label !== "SET" || !Object.hasOwn(values, field));
        operations[field] = label;
      }
    }
    if (selected.age && !ageMode) {
      assert.equal(selected.age.length, 1);
      ageMode = "single";
    }
    data.push({id: split + "-" + data.length, split, family, input,
      target: {intent, operations, selected, ageMode}, audit: {raw, candidates, check}});
  }

  // Assign paraphrase families before expanding combinations.
  for (const [field, name] of Object.entries({age:"年代", sex:"性別", time:"時間"})) {
    const a = "{" + field + "1}", b = "{" + field + "2}";
    const context = field === "time" ? "current" : field + "-active";
    const other = field === "time" ? "sex" : "time";
    const noun = other === "sex" ? "性別" : "時間";
    const active = field === "time" ? "sex-active" : context;
    for (const [family, phrase, label] of [
      ["remove", name+"の指定を外して", "CLEAR"],
      ["remove", name+"の指定を外さないで", "KEEP"],
      ["cancel", name+"の条件を解除して", "CLEAR"],
      ["cancel", name+"の条件を解除しないで", "KEEP"],
      ["same", name+"は今のままで", "KEEP"],
      ["choice", a+"に絞って", [1]],
      ["repair", a+"じゃなくて"+b+"にして", [2]],
      ["repair", a+"にして、"+b+"じゃないよ", [1]],
      ["undecided", a+"か"+b+"か迷ってる", "UNKNOWN"],
    ]) {
      const changes = {[field]: label};
      const intent = label === "UNKNOWN" ? "clarify" : "read.value";
      add("train", family, phrase, changes, intent, context);
      for (const [prefix, extra] of [["{place1}で、",{place:[1]}],["{date1}の分で、",{date:[1]}],
        ["{date1}の{place1}で、",{date:[1],place:[1]}]]) {
        add("train", family, prefix+phrase, {...changes,...extra}, intent, context);
      }
    }
    for (const [verb, op] of [["外して","CLEAR"],["外さないで","KEEP"]]) {
      add("train","scope",name+"は"+verb+"、"+noun+"は残して",
        {[field]:op}, "read.value", active);
    }
    add("train","scope",name+"は維持したいので"+noun+"の指定だけ消して",
      {[other]:"CLEAR"}, "read.value", active);
    add("dev","withdraw",name+"の絞り込みをやめたい",{[field]:"CLEAR"},"read.value",context);
    add("dev","withdraw",name+"の絞り込みをやめたくない",{},"read.value",context);
    add("dev","reverse",b+"と書いたけど正しくは"+a,{[field]:[2]},"read.value",context);
    add("dev","reverse",b+"で決定。"+a+"は取り消し",{[field]:[1]},"read.value",context);
    add("dev","preserve",noun+"をリセットしても"+name+"には触らないで",
      {[other]:"CLEAR"},"read.value",active);
  }

  for (const [intent, train, dev, changes] of [
    ["read.value","通過数を知りたい","何人通ったの",{}],
    ["read.series","時間ごとの推移を出して","一日の変化をグラフで見たい",{}],
    ["compare.difference","{time1}と{time2}で何人違う？","{time2}に比べて{time1}は何人多い？",{time:[1,2],baseline:"SET"}],
    ["compare.rate","先週比で何％増えた？","一週間前からの増減率は？",{baseline:"SET"}],
    ["rank.order","多い順に地点を並べて","人通りの上位地点は？",{}],
    ["derive.proportion","通過数の{ratio1}は何人？","全体に{ratio2}を掛けると何人？",{ratio:[1]}],
    ["explain.result","どうして増えたの？","落ち込んだ理由は何だろう",{}],
    ["clarify","{time1}か{time2}、どっちにしよう","まだ{time2}と{time1}で悩み中",{time:"UNKNOWN"}],
  ]) {
    add("train","purpose-"+intent,train,changes,intent);
    add("train","purpose-"+intent,"{date1}のデータで、"+train,{date:[1],...changes},intent);
    add("dev","alternative-"+intent,dev,changes,intent);
  }
  for (const [split, phrase] of [["train","なら{time1}で"],["dev","それなら{time2}をお願い"]]) {
    add(split,split+"-reply",phrase,{time:[1]},"read.value","current");
    add(split,split+"-reply",phrase,{time:[1],baseline:"SET"},"compare.difference","pending-difference");
  }
  add("train","future","予測に切り替えて",{forecast:"SET"});
  add("train","aggregate","合計で見たい",{metric:"SET"});
  add("train","attributes","{age1}の{sex1}に絞って",{age:[1],sex:[1]},"read.value","current","unsupported-cross-tab");
  add("train","attributes","性別を問わず{age1}で",{sex:"CLEAR",age:[1]},"read.value","sex-active");
  add("dev","attributes-dev","{sex2}で年代は{age2}に限定",{sex:[1],age:[1]},"read.value","current","unsupported-cross-tab");
  // The same two endpoints can denote an interval, a list, or a correction.
  for (const [split, family, phrase, mode, ids, intent] of [
    ["train","interval","{age1}から{age2}の通行量","range",[1,2]],
    ["train","interval","{age1}から{age2}に変更","single",[2]],
    ["train","interval","{age1}から{age3}までの通過数","range",[1,2]],
    ["train","list","{age1}と{age3}を合わせて","union",[1,2]],
    ["train","list","{age1}と{age3}の人数差","compare",[1,2],"compare.difference"],
    ["dev","dash","{age1}〜{age3}をまとめて集計","range",[1,2]],
    ["dev","replace","{age1}をやめて{age2}に切り替え","single",[2]],
    ["dev","discrete","{age1}と{age3}だけの合計","union",[1,2]],
    ["dev","discrete","{age1}と{age3}は何人違う？","compare",[1,2],"compare.difference"],
  ]) {
    add(split, family, phrase, {age:ids}, intent, "age-active", null, mode);
  }
  expand(add);
  probe(add);
  if (revised) revise(data, add);
  return data;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const out = process.argv[2];
  assert(out, "Specify an output directory");
  const data = rows(process.argv.includes("--revised"));
  mkdirSync(out, {recursive:true});
  for (const split of ["train","dev","probe"]) {
    const records = data.filter(r => r.split === split);
    writeFileSync(join(out, split+".jsonl"), records.map(r => JSON.stringify(r)).join("\n")+"\n");
    console.log(split, records.length);
  }
}
