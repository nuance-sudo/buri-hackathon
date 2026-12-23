import {mask} from "./generate.mjs";

// Use original offsets for restoration, never the model's own spelling.
export function prepare(app, text, base) {
  const spans = [];
  function collect(field, regex) {
    for (const m of text.matchAll(regex)) {
      if (m.groups?.rel) continue;
      spans.push({field,start:m.index,end:m.index + m[0].length});
    }
  }
  for (const alias of app.aliases.flatMap(s=>s.split("|")).filter(Boolean))
    collect("place",new RegExp(RegExp.escape(alias),"gi"));
  collect("date",app.TOKEN);
  collect("time",/(?:午前|午後|朝|夜|夕方)?(?:[0-9０-９一二三四五六七八九十]+時(?!間)(?:台|半)?|\d{1,2}:\d\d)/gu);
  collect("age",/70歳以上|0[~〜～]9歳|[0-9０-９]+代/g);
  collect("sex",/女性|女子|男性|男子/g);
  collect("ratio",/[0-9０-９]+(?:[.．][0-9０-９]+)?(?:%|％|パーセント|割(?!合))/gu);
  const keep = [];
  for (const span of spans.sort((a,b)=>(b.end-b.start)-(a.end-a.start)))
    if (!keep.some(x=>span.start<x.end && x.start<span.end)) keep.push(span);
  const {masked,candidates} = mask(text,keep);
  const context = base.age == null ? "current" : base.age >= 8 ? "sex-active" : "age-active";
  return {input:{masked,context},candidates};
}

// Restrict rewrites to self-contained filter edits. All final values still
// go through the application's parser and validated condition contract.
export function adapt(text, base, prepared, prediction) {
  const {candidates:c,input:{masked}} = prepared;
  const unchanged = {text,route:"rules"};
  const ask = reason => ({route:"confirm",reason});
  const {intent,operations:op,selected,ageMode} = prediction;
  const attrs = c.filter(x=>["age","sex"].includes(x.field));
  if (attrs.length > 1 && new Set(attrs.map(x=>x.field)).size>1) return ask("cross-tab");
  if (c.some(x=>x.index>2)) return ask("overflow");
  const field = c[0]?.field;
  const double = c.length===2 && c[1].field===field && ["age","sex","time"].includes(field);
  const repair = /訂正|間違|やっぱ|違う|違った|取り消|撤回|ではな|じゃな|の代わり|希望|なし|採用|決定|正し|忘れ|確定|省い|変更|キャンセル|切り替|決めた|じゃなく|ではあり|迷|未定|悩/.test(masked);
  if (double && repair) {
    if (intent!=="read.value" || op[field]!=="SET" || selected[field]?.length!==1 ||
        (field==="age" && ageMode!=="single") ||
        Object.keys(op).some(k=>k!==field && op[k]!=="KEEP") ||
        /比較|何人差|合計|グラフ|予測|先週|明日|昨日|解除|外して|リセット/.test(masked))
      return ask("ambiguous-repair");
    const picked = c[selected[field][0]-1];
    if (!picked) return ask("missing");
    return {route:"select",text:picked.value+"にして"};
  }
  if (attrs.length>1) return ask("multiple-attributes");
  if (c.length || !/時間|時刻|性別|年代/.test(text) ||
      !/解除|リセット|外|絞り込み|なく|消|中止|制限|やめ|クリア/.test(text)) return unchanged;
  if (/比較|合計|グラフ|予測|先週|明日|昨日/.test(text)) return unchanged;
  const active = base.age==null ? null : base.age>=8 ? "sex" : "age";
  if (intent!=="read.value" || Object.entries(op).some(([k,v])=>
    v!=="KEEP" && (v!=="CLEAR" || (k!=="time" && k!==active)))) return ask("unresolved");
  const edits = [];
  for (const [k,label] of [["time","時間"],["sex","性別"],["age","年代"]]) {
    if (op[k]!=="CLEAR") continue;
    if (!text.includes(label) && !(k==="time" && text.includes("時刻"))) return ask("no-evidence");
    edits.push(label+"を解除");
  }
  if (!edits.length) return ask("no-change");
  return {route:"clear",text:edits.join("、")};
}

// Explicit, complete clauses only. Do not let a predicted CLEAR override a
// protected field. A sex and an age filter share a single slot in the app.
function scoped(text,base) {
  const prefix = /^(時間帯?|時刻|性別|年代)(?:の(?:方|条件|指定|絞り込み))?(?:だけ|のみ)?(?:は|を|には|に)?/;
  const keep = /^(?:そのまま(?:で)?|残して|残したまま|維持(?:して)?|触らないで|やめたくない|外さないで|解除しないで|リセットしないで|消さないで)$/;
  const clear = /^(?:解除|クリア|リセット|外す|外して|消して|やめたい)(?:しても|して|する)?$/;
  const chunks=text.replace(/[。、,\s]+$/u,"").replace(/(残したまま|しても)(?=時間|時刻|性別|年代)/gu,"$1、").split(/[。、,]+/u);
  const edits = new Map();
  for (const chunk of chunks) {
    const m=prefix.exec(chunk);
    if (!m) return null;
    const name = /^時/.test(m[1]) ? "時間" : m[1];
    const action=chunk.slice(m[0].length);
    if (edits.has(name) || !(keep.test(action)||clear.test(action))) return null;
    edits.set(name,clear.test(action));
  }
  const changes=[];
  for (const [name,remove] of edits) {
    if (!remove) continue;
    if (name!=="時間" && (base.age==null || name!==(base.age>=8?"性別":"年代")))
      return {route:"confirm",reason:"inactive-filter"};
    changes.push(name+"を解除");
  }
  return {route:"scope",text:changes.join("、") || "そのまま"};
}

export function guarded(text,base,prepared,prediction) {
  const {candidates:c,input:{masked}}=prepared;
  const unchanged={route:"rules",text};
  if (!c.length) {
    if (!/解除|クリア|外|消|リセット|やめ|中止/.test(text)) return unchanged;
    const edit=scoped(text,base);
    if (edit) return edit;
    if (/時間|時刻|性別|年代/.test(text) && /ない|ず|そのまま|残|維持|だけ/.test(text))
      return {route:"confirm",reason:"unclear-scope"};
    return unchanged;
  }
  if (c.length===2 && c.every(x=>x.field==="time") && /比べ|差|比較|何件違|何人違/.test(masked))
    return unchanged;
  if (c.filter(x=>x.field==="age" || x.field==="sex").length>1 &&
      (c[0].field!==c[1].field || c.length>2 || /合算|合計|合わせ|まで|〜|～|プラス|と.+だけ/.test(masked)))
    return {route:"confirm",reason:"unsupported-attributes"};
  if (/迷|未定|悩|決められない/.test(masked) && c.some(x=>x.index>1))
    return {route:"confirm",reason:"undecided"};
  const proposal=adapt(text,base,prepared,prediction);
  if (proposal.route==="select" && /時間帯|今朝|明日|昨日|今週|先週|今日|当日|前日|全体|年代|性別|予測|実測|グラフ|最大|平均/.test(masked))
    return {route:"confirm",reason:"other-constraints"};
  return proposal;
}

export function agree(text,base,prepared,predictions) {
  const edits=predictions.map(p=>guarded(text,base,prepared,p));
  const first=edits[0];
  if (!first || edits.some(e=>e.route!==first.route || e.text!==first.text))
    return {route:"confirm",reason:"disagreement"};
  return first;
}
