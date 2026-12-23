// Split at the phrase level before adding location/date combinations.
export function expand(add) {
  const variants = [
    ["",{}], ["{date1}について、",{date:[1]}],
    ["{place1}では、",{place:[1]}], ["{place1}の{date1}なら、",{date:[1],place:[1]}],
  ];
  const prefixes = intent => intent === "rank.order" ? [...variants.slice(0,2), ["全地点で、",{}],["{date1}の全地点で、",{date:[1]}]] : variants;
  function train(phrase, changes, intent, state, mode) {
    for (const [prefix, extra] of prefixes(intent))
      add("train","extended",prefix+phrase,{...changes,...extra},intent,state,null,mode);
  }
  function dev(phrase, changes, intent, state, mode) {
    add("dev","unseen",phrase,changes,intent,state,null,mode);
  }
  for (const [field,name] of Object.entries({sex:"性別",age:"年代",time:"時間"})) {
    const x = "{"+field+"1}", y = "{"+field+"2}";
    const state = field === "time" ? "current" : field+"-active";
    for (const [emit, examples] of [
      [train, [
        [name+"をリセットして","CLEAR"],[name+"をリセットしないで","KEEP"],
        [name+"の指定は不要","CLEAR"],[name+"は残しておいて","KEEP"],
        [x+"を指定したい",[1]],[x+"に変えよう",[1]],
        [x+"、訂正して"+y,[2]],[x+"ではなく"+y+"でお願い",[2]],
        [x+"の方で。"+y+"は撤回",[1]],[x+"と"+y+"のどちらか未定","UNKNOWN"],
      ]],
      [dev, [
        [name+"のフィルタを消せる？","CLEAR"],[name+"は消さずにお願い","KEEP"],
        [name+"の制限なしで","CLEAR"],[name+"は現状維持で","KEEP"],
        [x+"に合わせられる？",[1]],[x+"は間違いで"+y+"が正解",[2]],
        [x+"を採用、"+y+"はなし",[1]],[x+"か"+y+"かまだ決められない","UNKNOWN"],
      ]],
    ]) for (const [phrase,op] of examples)
      emit(phrase,{[field]:op},op === "UNKNOWN" ? "clarify" : "read.value",state);
  }
  for (const [emit, endings] of [
    [train, [
      ["から","までを合算","range"],["～","の人数","range"],["以上","までの合計","range"],
      ["から","に切り替えて","single"],["を取り消して","の分にして","single"],
      ["と","のみ合算","union"],["及び","をまとめて","union"],["と","の差を知りたい","compare"],
    ]],
    [dev, [
      ["から","を通して何人？","range"],["〜","までを足すと？","range"],
      ["から","に変更したいです","single"],["の代わりに","を頼む","single"],
      ["および","だけ見たい","union"],["と","の二つを足して","union"],
      ["と","でどれだけ差がある？","compare"],["に比べ","は何人多い？","compare"],
    ]],
  ]) for (const [sep,end,mode] of endings)
    emit("{age1}"+sep+"{age3}"+end,{age:mode==="single"?[2]:[1,2]},
      mode==="compare"?"compare.difference":"read.value","age-active",mode);

  for (const [intent, changes, phrases, probes] of [
    ["read.value",{},["何人いる？","人通りはどれくらい？","通行量を出して","人数が知りたいです","延べ何件？"],
      ["何人くらいかな","通行数は？","どれだけ人が通った？","人数を表示できる？"]],
    ["read.series",{},["折れ線で表示","時系列が見たい","時間別の変化を教えて","一日の流れをグラフにして","毎時の推移は？"],
      ["各時間の推移を図にして","折れ線グラフにできる？","時刻ごとに並べて","一日の動きを可視化して"]],
    ["compare.difference",{time:[1,2],baseline:"SET"},["{time1}と{time2}の差は","{time1}から{time2}で何人増えた？","{time1}より{time2}は何人少ない？","{time1}対{time2}の人数差","{time1}と{time2}の差分を計算"],
      ["{time1}と{time2}の開きは何人","{time1}に対して{time2}は何人減った？","{time1}と{time2}の差を人数で","{time1}から{time2}で人数はどれだけ変化した？"]],
    ["compare.rate",{baseline:"SET"},["先週との増減率","前週比をパーセントで","一週間前より何割増？","先週より何パー減った？","前週からの伸び率は"],
      ["先週に対する変化率","前週より何％少ない？","先週と比べた伸びを割合で","一週前から何パー増？"]],
    ["rank.order",{},["人通りの多い地点順にして","地点別の順位表が欲しい","どこが一番多い？","人出のトップはどの地点？","地点のランキングを出そう"],
      ["どの地点が最多？","通行量順に地点を列挙して","人出が一位の場所は？","地点ごとに順位を付けよう"]],
    ["derive.proportion",{ratio:[1]},["人数の{ratio1}を計算","通行量の{ratio1}を出して","{ratio1}に相当する人数は","全体の{ratio1}だと何人","{ratio1}分の通過数を求めて"],
      ["{ratio1}にあたる通行量は？","全人数の{ratio1}って何人？","通過数に{ratio1}を掛けたい","総数のうち{ratio1}分を知りたい"]],
    ["explain.result",{},["増加の理由を知りたい","なぜ少ないの？","人出が落ちた原因は","この変動の背景を説明して","何が増加に影響したの"],
      ["どうして人通りが減少？","急に増えたのはなぜ","変化の要因を教えて","この結果になった理由は何？"]],
  ]) {
    for (const p of phrases) train(p,changes,intent);
    probes.forEach((p,i) => { const [prefix,extra] = prefixes(intent)[i]; dev(prefix+p,{...extra,...changes},intent); });
  }
  for (const [,phrases,probes] of [
    ["mean",["平均にして","時間平均で集計","平均値が欲しい","平均でお願い"],["平均を算出して","平均ならいくつ？"]],
    ["sum",["合計にして","通算で出して","合算したい","総和を求めて"],["合計は何件？","合算値を表示"]],
    ["peak",["最も多い時間は？","ピーク時刻は？","人出の最大時刻を教えて","一番多いのは何時？"],["最多の時間帯は？","何時がピークになる？"]],
  ]) {
    for (const p of phrases) train(p,{metric:"SET"});
    for (const p of probes) dev(p,{metric:"SET"});
  }
  for (const p of ["予測値でお願い","予測に変えて","予測モードで","予測の方を見たい"])
    train(p,{forecast:"SET"});
  for (const p of ["予測データを見せて","予測が知りたい"]) dev(p,{forecast:"SET"});
  for (const p of ["{time1}でよろしく","{time1}で頼む"]) {
    dev(p,{time:[1]},"read.value");
    dev(p,{time:[1],baseline:"SET"},"compare.difference","pending-difference");
  }
}
