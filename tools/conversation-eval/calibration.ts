// Calibration cases use independently labelled synthetic observations.
// Each group contains alternative utterances for one scenario.
import { group, at, answer, ask } from "./examples.js";

const north = at("04", 8);
const cic = at("12", 9);
const marie = at("11", 18);
const plaza = at("17", 18);
const mall = at("09", 11, { age: 3, metric: "sum", range: [11, 14] });
const market = at("20", 12, { metric: "sum", range: [12, 13] });

export const calibration = [
  // Locations (8). Named cameras, an alias and the change from area to point.
  ...group("place", "cal-cic", ["北口・中央の朝8時台の人通りを表示"], north,
    "read.value", answer(at("12", 8), "lookup", 120), [
      "CICビル前を見たい",
      "シックの観測地点に移って",
      "CICの朝8時の通過数は？",
    ]),
  ...group("place", "cal-south-rotary", ["マリエ富山の18時台を見ている"], marie,
    "read.value", answer(at("10", 18), "lookup", 120), [
      "南口ロータリーを選んで",
      "駅の南口ロータリーの人通りを表示して",
      "南口のロータリー横の観測地点を見せてもらえる？",
    ]),
  ...group("place", "cal-area-to-camera", ["富山駅エリアの9時台の通過数合計を確認"], at("area:1", 9),
    "read.value", answer(at("11", 9), "lookup", 120), [
      "マリエ富山のカメラだけなら何件？",
      "エリアの合計からマリエ富山の地点に切り替えて",
    ]),

  // Dates and hours (7). Explicit clock time, continuous window and a past date.
  ...group("time", "cal-evening-clock", ["北口中央の朝8時台を確認"], north,
    "read.value", answer(at("04", 19), "lookup", 120), [
      "夜7時の通過数を出して",
      "夕方を過ぎた19時台は何件ある？",
      "十九時の人通りを調べたい",
    ]),
  ...group("time", "cal-morning-window", ["CICビルの9時台を確認した"], cic,
    "read.value", answer(at("12", 8, { metric: "sum", range: [8, 10] }), "sum", 360), [
      "朝8時から10時台までに何件通ったか合計して",
      "8:00から11:00までの累計をお願い",
    ]),
  ...group("time", "cal-dated-evening", ["マリエ富山の本日18時台の数字を表示"], marie,
    "read.value", answer(at("11", 20, { day: "2026-06-06" }), "lookup", 100), [
      "6月6日の夜8時台なら何件？",
      "六月六日の二十時の通過数が知りたい",
    ]),

  // Continuing an investigation (10). Keep every condition not superseded.
  ...group("context", "cal-inherited-age", ["北口中央を選択", "朝の8時台", "40代に絞る"], at("04", 8, { age: 4 }),
    "read.value", answer(at("04", 9, { age: 4 }), "lookup", 6), [
      "1時間遅らせて",
      "じゃあ午前9時はどうだった？",
      "朝の時刻を9時台に直したい",
    ]),
  ...group("context", "cal-corrected-filter", ["CICビルの9時の通過数", "20代を表示して", "女性に変更"], at("12", 9, { age: 9 }),
    "read.value", answer(at("12", 9, { age: null }), "lookup", 120), [
      "性別の絞り込みはもう外して",
      "男女合わせた通過数に戻してほしい",
      "女性だけという指定をリセット",
    ]),
  ...group("context", "cal-keep-past-window", ["マリエ富山を表示", "6月6日に絞る", "18時台から20時台の平均"],
    at("11", 18, { day: "2026-06-06", metric: "mean", range: [18, 20] }),
    "read.value", answer(at("10", 18, { day: "2026-06-06", metric: "mean", range: [18, 20] }), "mean", 100, "件/時"), [
      "ごめん、南口ロータリーだった",
      "南口ロータリーに場所を訂正",
    ]),
  ...group("context", "cal-ambiguous-next", ["CICビルの9時を表示", "30代に変更", "40代に変更したい"],
    at("12", 9, { age: 4 }), "clarify", ask(at("12", 9, { age: 4 }), "intent"), [
      "さっきの、やっぱり違うかも",
      "それじゃなくて別のやつで",
    ]),

  // Comparisons (8). Previous week, ordinary Saturdays and discrete hours.
  ...group("comparison", "cal-evening-week", ["総曲輪フェリオで夕方18時台の通過数を確認"], plaza,
    "compare.difference", answer({ ...plaza, baseline: "week" }, "difference", 20, "件", "comparisonCard"), [
      "一週間前の同時刻より何件多かった？",
      "前の週の18時台と通過数の違いを知りたい",
      "先週土曜に対して今日は何件のプラスですか？",
    ]),
  ...group("comparison", "cal-normal-morning", ["北口中央の今朝8時台の人流を表示"], north,
    "compare.difference", answer({ ...north, baseline: "usual" }, "difference", 35, "件", "comparisonCard"), [
      "普段の土曜日の朝8時台より多いかな、件数差で知りたい",
      "今朝8時の人通りは、いつもの土曜日と何件違う？",
      "過去4週の土曜日の同じ時間と比べた件数差を見せて",
    ]),
  ...group("comparison", "cal-evening-pair", ["マリエ富山の18時台の実測を表示"], marie,
    "compare.difference", answer({ ...marie, pair: [18, 20] }, "difference", 0, "件", "comparisonCard"), [
      "18時台と20時台の差を出してほしい",
      "夕方6時と夜8時を比べると通過数は何件違う？",
    ]),

  // Forecast (5). Same place and time, source changes or unsupported attributes.
  ...group("forecast", "cal-forecast-morning", ["CICビルの朝9時台の人通りの実測を表示"], cic,
    "read.value", answer({ ...cic, forecast: true }, "lookup", 234), [
      "実測を見ているけど、9時台に出ていた予測値も教えて",
      "この地点の朝9時は何件と予想されていた？",
      "時刻は変えずに予測の数値を表示して",
    ]),
  ...group("forecast", "cal-forecast-sex", ["総曲輪フェリオの18時台", "男性の通過数に絞って"], at("17", 18, { age: 8 }),
    "read.value", ask(at("17", 18, { age: 8 }), "attribute"), [
      "男性のまま18時台の予測値が欲しい",
      "予測でも男性の通過数は出せる？",
    ]),

  // Charts and peaks (5). Preserve the investigated point. Skip missing observations.
  ...group("chart", "cal-marie-series", ["マリエ富山の18時台の人通りを調べて"], marie,
    "read.series", answer(marie, "series", 120, "件", "chart"), [
      "時刻ごとの通過数の折れ線グラフを出せる？",
      "マリエの時間帯別の推移に切り替えて",
      "夕方6時台を選択したまま一日のグラフを見せて",
    ]),
  ...group("chart", "cal-market-peak", ["中央通り12時台から13時台の合計を出して"], market,
    "rank.order", answer(at("20", 13, { metric: "peak", range: [12, 13] }), "peak", 298, "件", "chart"), [
      "その時間範囲でどの時刻がピークだったかグラフで見たい",
      "選んだ2時間の中で通過数が最大の時刻は何時台？",
    ]),

  // Analysis and advice (5). Require evidence and a concrete one-hour candidate.
  ...group("analysis", "cal-increase-evidence", ["総曲輪フェリオの18時台を前週と比較した"], { ...plaza, baseline: "week" },
    "explain.result", answer({ ...plaza, baseline: "week" }, "explain", 120, "件", "evidence"), [
      "増加した背景には何が考えられる？",
      "人通りが増えた要因は分かる？",
      "この差はどうして生じたと考えたらいい？",
    ]),
  ...group("analysis", "cal-one-hour-shop", ["マルート前で30代の人通りを調べたい", "11時台から14時台までの合計"], mall,
    "rank.order", answer(at("09", 13, { age: 3 }), "best", 12, "件", "recommendation"), [
      "この時間帯の中で出店できるのが1時間だけなら何時がよさそう？",
      "選択した範囲で一時間だけ出店するとしたら、通過数が最も多い時間を教えて",
    ]),

  // Proportions (2). A discrete preparation count and a change rate.
  ...group("proportion", "cal-tasting-ratio", ["北口中央の8時台を表示"], north,
    "derive.proportion", answer(north, "multiply", 12, "個", "parameterCard"), [
      "通過数の10パーセントを目安に試食を何個準備する？",
    ]),
  ...group("proportion", "cal-evening-change-rate", ["総曲輪フェリオ18時台の前週との差を確認"], { ...plaza, baseline: "week" },
    "compare.rate", answer({ ...plaza, baseline: "week" }, "rate", 20, "%", "comparisonCard"), [
      "この前週との差をパーセントで表すと何％増加したことになる？",
    ]),
];
