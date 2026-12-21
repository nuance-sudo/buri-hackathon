// Hand-labelled synthetic examples. The scorer never derives labels from the candidate application.
export const version = "kanburi-ja-1";
export type Split = "calibration" | "holdout";
export interface Conditions {
  site: string; // two-digit point ID or area:1 / area:2
  day: string;
  hour: number;
  age: number | null;
  forecast: boolean;
  range?: [number, number];
  metric: "hour" | "sum" | "mean" | "peak";
  baseline?: "week" | "usual";
  pair?: [number, number];
}
export interface Answer {
  conditions: Conditions;
  operation: string | null;
  view: string;
  clarify: string | null;
  value: number | null;
  unit: string | null;
}
export interface Example {
  id: string;
  group: string;
  split: Split;
  history: string[];
  base: Conditions;
  text: string;
  intent: string;
  expected: Answer;
}
const at = (site: string, hour: number, patch: Partial<Conditions> = {}): Conditions =>
  ({ site, day: "2026-06-13", hour, age: null, forecast: false, metric: "hour", ...patch });
const answer = (conditions: Conditions, operation: string, value: number | null, unit = "件", view = "summary"): Answer =>
  ({ conditions, operation, value, unit, view, clarify: null });
const compare = (c: Conditions, value: number | null, rate = false) =>
  answer(c, rate ? "rate" : "difference", value, rate ? "%" : "件", "comparisonCard");
const ask = (conditions: Conditions, clarify: string): Answer =>
  ({ conditions, operation: null, value: null, unit: null, view: "clarificationCard", clarify });
const share = (c: Conditions, value: number, unit: string) => answer(c, "multiply", value, unit, "parameterCard");
const chart = (c: Conditions, value: number) => answer(c, "series", value, "件", "chart");

function group(split: Split, group: string, history: string[], base: Conditions, intent: string, expected: Answer,
  questions: string[]): Example[] {
  return questions.map((text, i) => ({ id: group + "-" + (i + 1), group, split, history, base, text, intent, expected }));
}

const market = at("20", 13), previous = { ...market, baseline: "week" as const };
const mall = at("09", 13, { age: 3 }), square = at("17", 17), north = at("04", 9);
const range = at("09", 12, { age: 3, range: [12, 14], metric: "sum" });
const s = "calibration", h = "holdout";
export const examples = [
  ...group(s, "stock", ["中央通りの午後1時の通過数を前週と比べたい"], previous, "derive.proportion", share(market, 15, "個"), [
    "じゃあ通過数の5%で試食を何個用意すればいい？", "試食用に通過数の5%分だけ準備すると何個？",
    "通った20人に1人に試食を配りたい", "試食は５パーセント分として準備数を出して", "この地点で試食を20人に1人ずつ配る場合の個数は？",
  ]),
  ...group(s, "weekly-rate", ["総曲輪フェリオ17時台を前週と比較して"], { ...square, baseline: "week" }, "compare.rate",
    compare({ ...square, baseline: "week" }, 20, true), [
      "その増減率が知りたい", "先週から何%増えたの？", "今の数字で増加率も出せる？", "何パーセント増えたんだろう", "前週との差を伸び率で表して",
    ]),
  ...group(s, "two-hours", ["マルート前で30代だけ調べたい"], mall, "compare.difference",
    compare({ ...mall, hour: 12, pair: [12, 14] }, 3), [
      "12時と14時の差を教えて", "正午と午後二時を比較して", "十二時と十四時、通過数の差は？",
      "12時台と14時台で何件違う？", "12時 vs 14時 の件数を比べたい",
    ]),
  ...group(s, "continuous", ["今マルート前の30代を見てる"], mall, "read.value", answer(range, "sum", 25), [
    "12時から14時台までの総数は？", "正午から午後二時台までの合計を見たい", "12:00〜15:00の累計を出して",
    "12時台から14時台までの合計を教えて", "12時から15時までの合計通過数を表示",
  ]),
  ...group(s, "last-week-gap", ["中央通りの13時台の人流を見せて"], market, "compare.difference", compare(previous, 45), [
    "前週と比較すると何件の差？", "先週との差は何件かな", "同じ地点を前週と比べてほしい",
    "先週より何件増えたんだろう", "前週と今週の違いを件数で示して",
  ]),
  ...group(s, "point-change", ["マルート前の30代を12〜14時台の合計で表示"], range, "read.value",
    answer({ ...range, site: "17" }, "sum", 18), [
      "同じ条件で総曲輪フェリオも見せて", "場所だけフェリオに変更したい", "訂正、総曲輪フェリオでお願い",
      "今のを総曲輪フェリオに変えて", "総曲輪フェリオのほうはどう？",
    ]),
  ...group(s, "issued-chart", ["総曲輪フェリオの今日の夕方17時を選ぶ"], square, "read.series", chart({ ...square, forecast: true }, 234), [
    "ここの予測のグラフを見たい", "実測から予測の時系列へ切り替え", "17時を選んだまま予測をグラフで",
    "この場所の予測の推移は？", "予測の時間別グラフにしてくれる？",
  ]),
  ...group(s, "missing-end", ["中央通りの午後の通過数を見せて"], market, "read.value", ask(market, "endHour"), [
    "11時からの合計が欲しい", "14時以降の累計を教えて", "午後2時から、合計で表示して", "10時から総数を見せて", "正午からの合計通過数は？",
  ]),
  ...group(s, "rate-basis", ["北口中央の9時を表示して"], north, "compare.rate", ask(north, "baseline"), [
    "どれだけ増えたか増減率を見せて", "増加率っていくら？", "何パーセントの伸びですか", "人通りの伸び率だけ分かる？", "何％減ったのかな",
  ]),
  ...group(s, "zero", ["中央通りの1時台じゃなくて13時で"], market, "read.value", answer(at("20", 15), "lookup", 0), [
    "15時の人通りも知りたい", "その場所の午後3時は？", "15時台に切り替えて", "十五時なら何件？", "2時間後の値を調べて",
  ]),

  ...group(h, "leaflets", ["市民プラザの11時台は何件？"], at("14", 11), "derive.proportion",
    share(at("14", 11), 8, "枚"), [
      "通過数の10%分のチラシを用意すると何枚になる？", "そのうち1割にチラシを配りたい",
      "チラシを10人に1人に渡すなら何枚準備する？", "チラシを通過数の１０パーセント分だけ準備したい", "10%に案内チラシを配るとしたら何枚？",
    ]),
  ...group(h, "fractional", ["中央通りで13時の実測を表示"], market, "derive.proportion", share(market, 37.25, "件"), [
    "そのうち12.5%は何件に相当する？", "通過数の12.5パーセントを丸めずに知りたい",
    "この時間の１２．５％は何件相当かな", "通過数に12.5%を掛けた件数は？", "端数を残して12.5％が何件か計算して",
  ]),
  ...group(h, "invalid-share", ["総曲輪フェリオ17時の延べ通過数を確認"], square, "derive.proportion", ask(square, "factor"), [
    "通った人の120％に試食を配るなら？", "チラシを通過数の101%分準備", "試食を0人に1人に配りたい",
    "通過数の-2%にチラシを配るなら？", "試食が通過数の１００．５％分なら何個？",
  ]),
  ...group(h, "need-hour", ["マルート前で30代の12時と14時を比べる"], { ...mall, hour: 12, pair: [12, 14] },
    "derive.proportion", ask({ ...mall, hour: 12, pair: [12, 14] }, "hour"), [
      "この通過数の4％分の試食を準備するなら？", "チラシを通過数の4％分用意する場合の枚数は？",
      "25人に1人に試食を配ると何個になるかな", "試食を4パーセントに配りたい", "通過数の4％は何件に相当しますか",
    ]),
  ...group(h, "reverse-pair", ["マルート前で30代の16時台を表示"], { ...mall, hour: 16 }, "compare.difference",
    compare({ ...mall, hour: 14, pair: [14, 11] }, -5), [
      "14時と11時の順で差を出して", "午後二時と午前十一時の通過数を比較して",
      "１４時台と１１時台では何件違うの？", "14時vs11時で差分も欲しい", "十四時と十一時を比べた件数差は？",
    ]),
  ...group(h, "within-day-rate", ["マルート前の30代を11時台と13時台で比較"],
    { ...mall, hour: 11, pair: [11, 13] }, "compare.rate", compare({ ...mall, hour: 11, pair: [11, 13] }, 300, true), [
      "この二つの時間の増減率は？", "では何パーセント増えたんですか", "今の比較を増加率に直して",
      "どのくらい伸びた？ 伸び率で", "さっきの2つで何%の増加？",
    ]),
  ...group(h, "hourly-mean", ["30代に絞ってマルート前を確認"], mall, "read.value",
    answer({ ...range, metric: "mean" }, "mean", 8.3, "件/時"), [
      "12時から14時台までの時間平均は？", "12〜14時台の平均通過数が知りたい", "お昼12時から15時までの平均って？",
      "12:00〜15:00の平均をお願い", "正午から午後2時台までで1時間平均を表示",
    ]),
  ...group(h, "exclusive-end", ["マルート前で30代を選択"], mall, "read.value",
    answer({ ...range, hour: 11, range: [11, 13] }, "sum", 20), [
      "11時から14時までの合計を教えて", "11:00〜14:00に通った総数は？", "午前11時から午後2時までの累計は？",
      "11時から13時台を含めた合計は何件？", "十一時から十四時までの合計をチェック",
    ]),
  ...group(h, "usual", ["総曲輪フェリオの17時の通過数は？"], square, "compare.difference",
    compare({ ...square, baseline: "usual" }, 35), [
      "この時刻の普段の土曜日との差は何件？", "いつもの土曜と比較した差を表示して",
      "直前4回の同じ曜日の平均との差は？", "ふだんの同時刻と比べてください", "同時刻の過去4週の平均との差を調べたい",
    ]),
  ...group(h, "area-change", ["富山駅エリアの17時台の合計を表示"], at("area:1", 17), "read.value",
    answer(at("area:2", 17), "lookup", 1680), [
      "場所は総曲輪エリアのほうに変更", "総曲輪のエリア全体なら？", "西町エリアはどうですか",
      "今度は総曲輪だけにして", "同じ時間で総曲輪エリアの延べ通過数を見たい",
    ]),
  ...group(h, "previous-date", ["マルート前の14時に30代を表示"], { ...mall, hour: 14 }, "read.value",
    answer({ ...mall, day: "2026-06-06", hour: 14 }, "lookup", 6), [
      "同じ場所の先週の実測を見たい", "ここを前週の日付にして", "このまま先週の同じ時刻を表示",
      "先週の土曜日ならどうですか", "先週の同じ時間帯に戻して",
    ]),
  ...group(h, "forecast-age", ["マルート前、30代で13時台を指定"], mall, "read.series", ask(mall, "attribute"), [
    "同じ30代の予測グラフを出して", "30代だけで予測の時系列は見られる？", "この場所の30代の予測を時間別に表示",
    "予測のグラフに切り替えて、30代に絞って", "30代の予測値の推移が見たい",
  ]),
  ...group(h, "gap", ["中央通りの13時台の人流を調べて"], market, "read.value",
    answer({ ...market, metric: "sum", range: [13, 15] }, "sum", null), [
      "13時から15時台までの合計は何件？", "13時台〜15時台を合計すると？", "午後1時から午後4時までの累計を知りたい",
      "13:00〜16:00の合計通過数は？", "十三時から十五時台までの総数は？",
    ]),
  ...group(h, "empty-base", ["中央通りの16時台を先週と比較"], at("20", 16, { baseline: "week" }), "compare.rate",
    compare(at("20", 16, { baseline: "week" }), null, true), [
      "じゃあ先週からの伸び率は？", "前週から何パーセント変わった？", "今の差を増減率でも示して",
      "先週より何パーセント増えたのですか", "前週と比べた変化率を出して",
    ]),
  ...group(h, "peak", ["マルート前、30代で12時台から14時台を合計"], range, "rank.order",
    answer({ ...range, hour: 13, metric: "peak" }, "peak", 12, "件", "chart"), [
      "この3時間のうちピークは？", "この時間帯で最も多いのは何時？", "同じ条件で一番混む時間を見せて",
    ]),
  ...group(h, "explanation", ["中央通りの13時の通過数を先週と比較して"], previous, "explain.result",
    answer(previous, "explain", 298, "件", "evidence"), [
      "なぜそんなに増えたのかな", "さっきの差の原因を教えて",
    ]),
  ...group(h, "time-chart", ["総曲輪フェリオ17時の人通りを見た"], square, "read.series", chart({ ...square, hour: 16 }, 120), [
    "16時のグラフに切り替えてほしい", "午後4時を中心に時系列で見せて", "16時台を選んだグラフにして",
    "１６時の時間別グラフが欲しい", "16時台の人通りをグラフで出して",
  ]),
  ...group(h, "observations", ["中央通りの13時の予測を見せて"], { ...market, forecast: true }, "read.value",
    answer(market, "lookup", 298), [
      "中央通りの13時台を実測で表示", "予測から実測に戻して", "この時刻に実際に観測した実測を出して",
      "13時の実績なら何件？", "同じ条件で実測に切り替えたい",
    ]),
  ...group(h, "remove-filter", ["マルート前で30代、13時の値は？"], mall, "read.value",
    answer({ ...mall, age: null }, "lookup", 120), [
      "年代の指定を解除して", "全年代では何件かな", "今の時間で全体を表示",
      "年齢を問わず人流を調べたい", "全属性に戻した件数が知りたい",
    ]),
  ...group(h, "ambiguous", ["市民プラザで11時を先週と比較して"], at("14", 11, { baseline: "week" }), "clarify",
    ask(at("14", 11, { baseline: "week" }), "intent"), [
      "もしも8％なら？", "では1割のケースは？", "３％だったらどう？", "ここで７パーセントなら？", "今の話、9%だと？",
    ]),
  ...group(h, "shift", ["マルート前、30代の11時台"], { ...mall, hour: 11 }, "read.value",
    answer({ ...mall, hour: 12 }, "lookup", 5), [
      "次の時間も見たい", "ここから1時間後は何件？", "時刻だけ12時台に変更して",
      "この地点の正午を表示して", "今の場所のままで十二時にして",
    ]),
];
