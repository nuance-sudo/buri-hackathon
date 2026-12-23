// Freeze before scoring. These challenge items are never part of either train set.
export function probe(add) {
  for (const [field, name, other, noun] of [
    ["age","年代","time","時間"], ["time","時間","sex","性別"], ["sex","性別","time","時間"],
  ]) {
    const x = "{"+field+"1}", y = "{"+field+"2}";
    const context = field === "age" ? "age-active" : "sex-active";
    for (const [s, pick] of [
      [x+"が希望です。"+y+"ではありません",1],
      [x+"ではありません。希望は"+y,2],
      [x+"で確定、"+y+"の話は忘れて",1],
      [x+"の話は忘れて、"+y+"で確定",2],
      [x+"に決めたので"+y+"は省いて",1],
      [x+"を省いて"+y+"に決めた",2],
    ]) add("probe","direction",s,{[field]:[pick]},"read.value",context);
    for (const [s,changes] of [
      [name+"の条件をなくせますか",{[field]:"CLEAR"}],
      [name+"の条件をなくさないでもらえる？",{}],
      [name+"で絞るのは中止で",{[field]:"CLEAR"}],
      [name+"で絞るのは中止しないで",{}],
      [noun+"の方はそのまま、"+name+"の方だけ解除",{[field]:"CLEAR"}],
      [noun+"の方だけ解除、"+name+"の方はそのまま",{[other]:"CLEAR"}],
    ]) add("probe","negation",s,changes,"read.value",context);
  }
  for (const [mode, phrases] of [
    ["range",["{age1}から{age3}の間を全部含めて","{age1}～{age3}の延べ人数","{age1}から{age3}まで一括でお願い"]],
    ["union",["{age1}と{age3}の二世代に限って","{age1}プラス{age3}の人数","{age1}、{age3}の二組だけ足して"]],
    ["single",["{age1}から{age3}へ移して","{age1}から今度は{age3}にしよう","{age1}から{age3}への変更をお願い"]],
    ["compare",["{age1}と{age3}で差は何人分？","{age1}より{age3}は何人少ないの","{age1}対{age3}の差分が見たい"]],
  ]) for (const s of phrases)
    add("probe","age-mode",s,{age:mode==="single"?[2]:[1,2]},
      mode==="compare"?"compare.difference":"read.value","age-active",null,mode);
  for (const [s,intent,c] of [
    ["{place1}の{time1}の人数、分かる？","read.value",{place:[1],time:[1]}],
    ["{date1}の人出を一時間ずつ図で","read.series",{date:[1]}],
    ["前の週より何パーセント伸びた？","compare.rate",{baseline:"SET"}],
    ["人の多い場所から順番に見たい","rank.order",{}],
    ["全員の{ratio1}だと何人になるかな","derive.proportion",{ratio:[1]}],
    ["ここまで減ったのはどうして？","explain.result",{}],
    ["{time1}と{time2}でどれだけ人数が違うの","compare.difference",{time:[1,2],baseline:"SET"}],
    ["{age1}と{age2}、まだどちらとも言えない","clarify",{age:"UNKNOWN"}],
    ["{time1}にするか{time2}にするか考え中","clarify",{time:"UNKNOWN"}],
    ["{sex1}か{sex2}、選ぶのは後で","clarify",{sex:"UNKNOWN"}],
    ["{place1}の時間平均が知りたいな","read.value",{place:[1],metric:"SET"}],
    ["実測から予測表示に変更","read.value",{forecast:"SET"}],
  ]) add("probe","general",s,c,intent);
}
