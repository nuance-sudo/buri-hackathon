// Exchange redundant prefixes in place to keep batch positions paired.
export function revise(data, add) {
  const slots = [];
  for (const [i,r] of data.entries()) {
    if (r.split !== "train") continue;
    const s = r.input.masked;
    if (["remove","cancel","same","choice","repair","undecided"].includes(r.family)
        && /^\[(DATE|PLACE)_/.test(s)) slots.push(i);
    if (r.family === "extended" && /^\[(DATE|PLACE)_/.test(s) &&
        (["age-active","sex-active"].includes(r.input.context) ||
        /^時間(?!平均)|^\[TIME_1\]/.test(s.split("、").slice(1).join("、")) &&
        ["read.value","clarify"].includes(r.target.intent))) slots.push(i);
  }
  const initial = data.length;
  for (const [field, name, other, noun] of [
    ["age","年代","time","時間"], ["time","時間","sex","性別"], ["sex","性別","time","時間"],
  ]) {
    const x = "{"+field+"1}", y = "{"+field+"2}";
    const state = field === "time" ? "current" : field+"-active";
    const both = field === "age" ? "age-active" : "sex-active";
    const emit = (family,s,op) => add("train",family,s,{[field]:op},
      op==="UNKNOWN"?"clarify":"read.value",state);
    for (const [first,last] of [
      [x+"にする。"+y+"じゃない", x+"じゃない。"+y+"にする"],
      [x+"が正しい。"+y+"は間違い", x+"は間違い。"+y+"が正しい"],
      [x+"でお願い。"+y+"はキャンセル", x+"はキャンセル。"+y+"でお願い"],
      [x+"を残して"+y+"を消す", x+"を消して"+y+"を残す"],
      [x+"に決定、"+y+"はやめた", x+"はやめて"+y+"に決定"],
      [x+"に絞る。"+y+"は撤回する", x+"を撤回して"+y+"に絞る"],
      [x+"の方。"+y+"は違う", x+"は違う。"+y+"の方"],
      [x+"にして、"+y+"にはしないで", x+"にはしないで"+y+"で"],
      [x+"を使う。"+y+"は不要", x+"は不要。"+y+"を使う"],
      [x+"で頼むよ。"+y+"の指定は破棄", x+"の指定を破棄して"+y+"で頼むよ"],
      [x+"にして"+y+"を取り消して", x+"を取り消して"+y+"にして"],
      [x+"でいいよ、"+y+"は却下", x+"は却下、"+y+"でいいよ"],
    ]) {
      emit("repair-pair",first,[1]);
      emit("repair-pair",last,[2]);
    }
    emit("repair-pair",x+"を選ぶ。"+y+"は無視して",[1]);
    for (const [clear,keep] of [
      ["を消して","を消さないで"],["指定をやめて","指定をやめないで"],
      ["の条件をなくしたい","の条件をなくしたくない"],
      ["で絞るのをやめよう","で絞るのをやめるつもりはない"],
      ["を解除したい","を解除したくない"],["は指定なし","の指定は維持"],
      ["の制限を外す","の制限は外さない"],["フィルターをクリア","フィルターはクリア禁止"],
    ]) {
      emit("negation-pair",name+clear,"CLEAR");
      emit("negation-pair",name+keep,"KEEP");
    }
    for (const [a,b,clear] of [[name,noun,other],[noun,name,field]]) {
      for (const s of field === "sex" ? [a+"を固定し"+b+"をリセット",b+"の条件だけ外し"+a+"はそのまま",a+"を解除せず"+b+"を解除"] : [a+"を残して"+b+"は解除", b+"は消すけど"+a+"は維持",
        a+"には変更を加えず"+b+"を外す"])
        add("train","scope-pair",s,{[clear]:"CLEAR"},"read.value",both);
    }
    for (const s of [x+"か"+y+"で迷うな",x+"と"+y+"、まだ決まってない",
      x+"と"+y+"の選択は保留",x+"にするか"+y+"にするか未定です"])
      emit("uncertain",s,"UNKNOWN");
  }
  for (const text of ["{age1}を指定、{age3}は取りやめ","{age1}で。{age3}の方は取り下げ",
    "{age1}だけ。{age3}じゃないからね"])
    add("train","age-first",text,{age:[1]},"read.value","age-active");
  for (const [mode, phrases] of [
    ["range",["から|まで","から|を含む各年代","〜|の範囲","～|の全世代","から|の人出","〜|の合計",
      "から|にわたる通行量","以上|以下の人数","から|まで全て","～|の区間","〜|に絞る","から|を対象に","から|の各層を合算"]],
    ["union",["と|の二つだけ","と|を足す","と|を合わせた人数","と|だけお願い","及び|の通過数",
      "と|の二世代","、|に限定","と|の合算値","と|を選択","と|に限る","と|を抽出","と|の両方で","と|を足した合計"]],
    ["compare",["と|を比べた差","と|の人数の違い","と|を比較して差分を出して","と|の通行量の差",
      "に対して|は何人多い","と|の差は何人？","と|で何人の開き？","より|は何人多い？",
      "と|の差を算出","と|は何人差","対|の通過数の差","と|の人数を引き算","と|で通行量にどのくらい差がある？"]],
  ]) for (const phrase of phrases)
    add("train","age-"+mode,"{age1}"+phrase.replace("|","{age3}"),{age:[1,2]},
      mode==="compare"?"compare.difference":"read.value","age-active",null,mode);
  const replacement = data.splice(initial);
  if (slots.length !== replacement.length) throw Error([slots.length,replacement.length]);
  slots.forEach((slot,i) => { data[slot] = {...replacement[i],id:"revised-"+slot}; });
}
