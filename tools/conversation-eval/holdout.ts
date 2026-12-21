import { answer, ask, at, group, type Conditions } from "./examples.js";

const lookup = (c: Conditions, n: number | null) => answer(c, "lookup", n);
const compare = (c: Conditions, n: number | null) => answer(c, "difference", n, "件", "comparisonCard");
const chart = (c: Conditions, n: number) => answer(c, "series", n, "件", "chart");
const plaza = at("14", 11);
const street = at("20", 13);
const mall = at("09", 11, { age: 3 });
const lunch = at("09", 11, { age: 3, range: [11, 13], metric: "sum" });
const lastSaturday = "2026-06-06";
const plazaWeek = { ...plaza, baseline: "week" as const };
const zeroWeek = at("20", 15, { baseline: "week" });
const predicted = at("20", 15, { forecast: true });

export const holdout = [
  // 地点名の別表記、エリア全体と1地点の切り替え
  ...group("place", "plaza-camera", ["ユウタウンの11時台を見ている"], at("16", 11), "read.value", lookup(plaza, 73), [
    "市民プラザの方を見たい", "今の時間で市民プラザを探して", "じゃあ市民プラザは何件？",
  ]),
  ...group("place", "base-spelling", ["午後1時の中央通りを表示"], street, "read.value", lookup(at("19", 13), 120), [
    "SOGAWA BASEに移って", "旧富山西武のところを表示して", "sogawa base の前なら何件？",
  ]),
  ...group("place", "district-total", ["中央通りの13時台を調べている"], street, "read.value", lookup(at("area:2", 13), 1858), [
    "総曲輪エリア全体の通過数は？", "西町エリアの合計も見せて", "総曲輪のエリアに広げたら何件かな",
  ]),
  ...group("place", "single-camera", ["11時台の総曲輪エリア全体を見せて"], at("area:2", 11), "read.value", lookup(plaza, 73), [
    "市民プラザだけに絞って", "市民プラザのカメラ1台だけだと？", "今の時間の市民プラザを選択",
  ]),
  ...group("place", "station-corridor", ["6月6日の正午にマルート前を見ている"], at("09", 12, { day: lastSaturday }),
    "read.value", lookup(at("07", 12, { day: lastSaturday }), 100), [
      "南北自由通路を見せて", "自由通路なら何件だった？", "同じ日の正午に南北自由通路はどう？",
    ]),

  // 日付と時間帯、欠測と実測ゼロ
  ...group("time", "earlier-saturday", ["市民プラザの今日の11時を選択"], plaza, "read.value",
    lookup(at("14", 11, { day: lastSaturday }), 50), [
      "6月6日の11時台を見たい", "6/6の午前11時だと何件？", "先週の同じ時刻の実績を表示して",
    ]),
  ...group("time", "lunch-count", ["マルート前で30代の様子を調べている"], mall, "read.value", answer(lunch, "sum", 20), [
    "午前11時から13時台まで通して合計何件？", "11時から午後2時までの通過数を足して", "11:00〜14:00の累計は？",
  ]),
  ...group("time", "mean-two-slots", ["マルート前の11時台、30代を表示"], mall, "read.value",
    answer(at("09", 11, { age: 3, range: [11, 12], metric: "mean" }), "mean", 4, "件/時"), [
      "11時から12時台までの1時間平均を教えて", "午前11時から午後1時までの時間平均は？", "11:00〜13:00の平均が欲しい",
    ]),
  ...group("time", "missing-slot", ["中央通りの正午の件数を確認"], at("20", 12), "read.value", lookup(at("20", 14), null), [
    "午後2時台は記録ある？", "14時の通過数を見てみたい",
  ]),
  ...group("time", "zero-after-gap", ["中央通りの14時は欠測だった"], at("20", 14), "read.value", lookup(at("20", 15), 0), [
    "じゃあ1時間後はどうかな", "15時は記録されてる？",
  ]),
  ...group("time", "unfinished-window", ["市民プラザの11時にいる"], plaza, "read.value", ask(plaza, "endHour"), [
    "16時からの通過数を合計して", "午後4時以降の合計はどれくらい？",
  ]),

  // 最新の確定条件を優先し、明示された項目だけ変更する
  ...group("context", "correct-age", ["マルート前を調べたい", "20代にして", "13時に変更"], at("09", 13, { age: 2 }),
    "read.value", lookup(at("09", 13, { age: 3 }), 12), [
      "ごめん、30代だった", "年代だけ30代に変えよう", "やっぱり30代の方をお願い",
    ]),
  ...group("context", "keep-age-and-date", ["中央通りの20代", "6月6日に戻す", "16時にして", "やっぱり30代で"],
    at("20", 16, { age: 3, day: lastSaturday }), "read.value", lookup(at("26", 16, { age: 3, day: lastSaturday }), 6), [
      "この条件で千石町通りもお願い", "千石町のほうに移って", "場所だけ千石町通りに切り替えて",
    ]),
  ...group("context", "keep-window", ["市民プラザを調べる", "30代が知りたい", "11時から13時台まで合計して"],
    { ...lunch, site: "14" }, "read.value", answer(lunch, "sum", 20), [
      "マルート前でも同じ集計をして", "あ、マルート前でお願い", "場所をマルート前に直して",
    ]),
  ...group("context", "replace-clock", ["中央通りが見たい", "15時で", "やっぱり14時台"], at("20", 14),
    "read.value", lookup(street, 298), [
      "もう1時間前に戻して", "訂正、午後1時ね", "時刻だけ13時台に直したい",
    ]),
  ...group("context", "revoke-age", ["市民プラザを11時にして", "女性に絞って", "30代に変えて"], { ...plaza, age: 3 },
    "read.value", lookup(plaza, 73), [
      "年代の絞り込みを解除して", "年齢を問わず全部見せて", "いったん全属性で見たい",
    ]),
  ...group("context", "next-slot", ["マルート前の11時を表示", "30代を選択", "正午に進めて"], at("09", 12, { age: 3 }),
    "read.value", lookup(at("09", 13, { age: 3 }), 12), [
      "じゃあ次の時間は？", "続けて1時間後に進もう", "そこからもう1時間後の件数は？",
    ]),
  ...group("context", "one-endpoint", ["総曲輪フェリオで10時から12時台を合計", "市民プラザで見たい"],
    at("14", 10, { range: [10, 12], metric: "sum" }), "read.value", lookup(plaza, 73), [
      "11時台だけに戻して", "そこは午前11時だけでいいよ",
    ]),

  // 前週、普段、地点、2時刻の区別
  ...group("comparison", "week-plaza", ["今週の市民プラザの11時台を表示"], plaza, "compare.difference", compare(plazaWeek, 23), [
    "先週より何件多かった？", "前週の同じ時間と比べてくれる？", "先週の土曜との差を件数で教えて",
  ]),
  ...group("comparison", "week-zero", ["中央通りの午後3時は0件だった"], at("20", 15), "compare.difference", compare(zeroWeek, -100), [
    "先週から何件減った？", "前週と比べると差はどれくらい？", "午後3時台の先週との差が見たい",
  ]),
  ...group("comparison", "usual-transit", ["南北自由通路の16時台を見ている"], at("07", 16), "compare.difference",
    compare(at("07", 16, { baseline: "usual" }), 35), [
      "いつもの土曜日より何件多い？", "普段の同じ曜日と比べてみて", "過去4回の土曜日の平均との差は？",
    ]),
  ...group("comparison", "noon-pair", ["マルート前で午前11時の30代を見せて"], mall, "compare.difference",
    compare({ ...mall, pair: [11, 14] }, 5), [
      "11時と14時だと何件の差？", "午前11時と午後2時を比べて", "十一時台と十四時台の件数差を調べたい",
    ]),
  ...group("comparison", "two-cameras", ["中央通りを13時に合わせて"], street, "compare.difference",
    compare(at("20,14", 13), 178), [
      "中央通りと市民プラザは何件違う？", "中央通りと市民プラザで人通りを比較して", "中央通りと市民プラザの差を見たい",
    ]),

  // 予測と実測、属性の制限
  ...group("forecast", "zero-to-forecast", ["中央通りの15時台は実測0件"], at("20", 15), "read.value", lookup(predicted, 234), [
    "15時台の予測は何件だったの？", "同じ条件で予測の方も表示して", "ここの予測値に切り替えたい",
  ]),
  ...group("forecast", "return-to-count", ["市民プラザの11時の予測値を確認"], { ...plaza, forecast: true }, "read.value", lookup(plaza, 73), [
    "実測だと何件だった？", "予測をやめて11時の実績を見たい", "同じ地点の実測値に切り替え",
  ]),
  ...group("forecast", "predicted-series", ["千石町通りの昼12時を選んだ"], at("26", 12),
    "read.series", chart(at("26", 12, { forecast: true }), 234), [
      "この地点の予測を時系列で出して", "正午を選んで予測のグラフを見たい",
    ]),
  ...group("forecast", "unsupported-band", ["市民プラザの11時にして", "20代だけ選択"], { ...plaza, age: 2 },
    "read.series", ask({ ...plaza, age: 2 }, "attribute"), [
      "20代の予測の推移をグラフで見せて", "20代に絞った予測を時間別に出せますか",
    ]),

  // グラフの選択時刻と、ピーク・地点順位
  ...group("chart", "graph-clock", ["千石町通りの12時台を見せて"], at("26", 12), "read.series", chart(at("26", 15), 120), [
    "15時台に合わせてグラフを開いて", "午後3時を選んで推移を見せて", "15時のところを時間別グラフで見たい",
  ]),
  ...group("chart", "graph-with-age", ["マルート前の正午を選択", "30代に変更"], at("09", 12, { age: 3 }),
    "read.series", chart(at("09", 12, { age: 3 }), 5), [
      "この年代のままで時間ごとの推移を見たい", "30代のグラフにしてくれる？",
    ]),
  ...group("chart", "peak-across-gap", ["中央通りの11時から15時台を見たい"], at("20", 11, { metric: "sum", range: [11, 15] }),
    "rank.order", answer(at("20", 13, { metric: "peak", range: [11, 15] }), "peak", 298, "件", "chart"), [
      "この範囲で人通りのピークは何時？", "その間で一番にぎわう時刻は？", "通過数が最大だった時間をグラフで教えて",
    ]),
  ...group("chart", "busiest-site", ["市民プラザの13時台を見ている"], at("14", 13), "rank.order",
    { ...answer(at("20,01", 13, { rankingArea: null }), "rank", 298, "件", "ranking"), leader: "20" }, [
      "13時台の人通りが一番多い地点はどこ？", "全地点のランキングで午後1時のトップを教えて",
    ]),

  // 原因の断定を避けて根拠を示す。出店候補では選ばれた時刻と通過数を問う
  ...group("analysis", "more-passages", ["市民プラザの11時台を先週と比較したい"], plazaWeek,
    "explain.result", answer(plazaWeek, "explain", 73, "件", "evidence"), [
      "この増加の原因って分かるの？", "なぜ先週より多かったんだろう", "その差が出た理由を説明してほしい",
    ]),
  ...group("analysis", "fewer-passages", ["中央通りの15時にして", "前週と比較したい"], zeroWeek,
    "explain.result", answer(zeroWeek, "explain", 0, "件", "evidence"), [
      "どうして0件になったんだろう", "人通りが減った要因を知りたい", "この落ち込みの理由は何だろう？",
    ]),
  ...group("analysis", "street-stall", ["中央通りで出店を考えている", "12時から15時台までを表示"],
    at("20", 12, { range: [12, 15], metric: "sum" }), "rank.order", answer(street, "best", 298, "件", "recommendation"), [
      "この中で1時間だけ出店するならいつがいい？", "通過数を重視して一時間だけ販売するなら何時にする？",
    ]),
  ...group("analysis", "short-visit", ["マルート前で30代を選択", "11時台と12時台の合計を表示"],
    at("09", 11, { age: 3, range: [11, 12], metric: "sum" }), "rank.order",
    answer(at("09", 12, { age: 3 }), "best", 5, "件", "recommendation"), [
      "1時間だけ下見できるならおすすめは何時？", "この年代が多い時間に1時間だけ出店したい",
    ]),

  // 試算、実際の変化率、何を求めるか不明な割合を区別する
  ...group("proportion", "handouts", ["ユウタウンの正午の通過数を表示"], at("16", 12),
    "derive.proportion", answer(at("16", 12), "multiply", 6, "枚", "parameterCard"), [
      "通過数の5%分のチラシなら何枚用意する？", "20人に1人にチラシを配るなら何枚必要？",
    ]),
  ...group("proportion", "drop-rate", ["中央通りの15時台を前週と比較すると今週は0件"], zeroWeek,
    "compare.rate", answer(zeroWeek, "rate", -100, "%", "comparisonCard"), [
      "今週の増減率は計算できる？", "先週から何パーセント減ったことになる？",
    ]),
  ...group("proportion", "unclear-factor", ["千石町通りの正午を前週と比べて"], at("26", 12, { baseline: "week" }),
    "clarify", ask(at("26", 12, { baseline: "week" }), "intent"), ["じゃあ6％ならどう？"]),
];
