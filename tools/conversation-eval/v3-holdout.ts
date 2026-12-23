// Hand-authored, evaluation-only questions for #152. No application imports.
// The values below come from the synthetic replay table and the requested
// operands. They must never be used to construct or tune model prompts.
import { answer, ask, at, type Answer, type Category, type Conditions, type Example } from "./examples.js";
import type { ConditionField } from "./condition-labels.js";

export type Operands = Partial<Record<ConditionField, string>>;
export type Words = Partial<Record<ConditionField, string[]>>;
type Question = [text: string, anchors: Words];
type Row = Example & { category: Category; operands: Operands; anchors: Words };
const rows: Row[] = [];

function add(category: Category, name: string, history: string[], base: Conditions, intent: string,
  expected: Answer, operands: Operands, questions: Question[]) {
  const group = "v3-" + name;
  questions.forEach(([text, anchors], i) => rows.push({
    id: group + "-" + (i + 1), group, split: "holdout", category, history, base,
    text, intent, expected, operands, anchors,
  }));
}
const lookup = (c: Conditions, n: number | null) => answer(c, "lookup", n);
const compare = (c: Conditions, n: number | null) => answer(c, "difference", n, "件", "comparisonCard");
const series = (c: Conditions, n: number) => answer(c, "series", n, "件", "chart");
const share = (c: Conditions, n: number, unit: string) => answer(c, "multiply", n, unit, "parameterCard");
const past = "2026-06-06";
const mall = at("09", 12, { age: 3 });
const street = at("20", 13);
const plaza = at("14", 11);
const plazaWeek = { ...plaza, baseline: "week" as const };

// Place (15): different cameras, area expansion and competing mentions.
add("place", "bank-change", ["中央通りの13時台に合わせた"], street, "read.value",
  lookup(at("21", 13), 120), { place: "21" }, [
    ["北陸銀行の前に切り替えてくれる？", { place: ["北陸銀行"] }],
    ["市民プラザかな。いや、北陸銀行の観測地点の方だった。", { place: ["北陸銀行"] }],
    ["同じ時間の北陸銀行はどんな感じ？", { place: ["北陸銀行"], time: ["同じ時間"] }],
  ]);
add("place", "north-east", ["駅の北口西側の10時台を調べている"], at("03", 10), "read.value",
  lookup(at("05", 10), 120), { place: "05" }, [
    ["北口の西じゃなくて北口東の方ね", { place: ["北口東"] }],
    ["北口・東のカメラで同じ条件を見せて", { place: ["北口・東"] }],
    ["観測地点を北口東に修正したいです", { place: ["北口東"] }],
  ]);
add("place", "area-station", ["マリエ富山で午前10時の実測を表示"], at("11", 10), "read.value",
  lookup(at("area:1", 10), 1560), { place: "area:1" }, [
    ["この1地点じゃなくて富山駅エリア全体を見渡したい", { place: ["富山駅エリア"] }],
    ["駅周辺全体の人通りに広げてくれる？", { place: ["駅周辺"] }],
    ["富山駅周辺の観測地点を全部合わせた件数は", { place: ["富山駅周辺"] }],
  ]);
add("place", "underground-from-area", ["9時台の富山駅エリア全体を確認中"], at("area:1", 9), "read.value",
  lookup(at("08", 9), 120), { place: "08" }, [
    ["地下道南口の観測地点だけを見たい", { place: ["地下道南口"] }],
    ["エリアをやめて地下道南口に絞ってほしい", { place: ["地下道南口"] }],
    ["そのうち地下道のカメラなら何件ある？", { place: ["地下道"] }],
  ]);
add("place", "urban-spelling", ["南北自由通路の6月6日、17時台を見ている"], at("07", 17, { day: past }),
  "read.value", lookup(at("02", 17, { day: past }), 100), { place: "02" }, [
    ["アーバンプレイスに場所を変えるとどう？", { place: ["アーバンプレイス"] }],
    ["アーバンの観測地点を選択したい", { place: ["アーバン"] }],
    ["今の日と時刻でアーバンプレイスの値もお願い", { place: ["アーバンプレイス"], date: ["今の日"], time: ["時刻"] }],
  ]);

// Time (15): historical dates, missing/zero observations and continuous windows.
add("time", "past-date", ["6月13日の千石町通り、午前10時を表示"], at("26", 10), "read.value",
  lookup(at("26", 16, { day: "2026-05-30" }), 90), { date: "2026-05-30", time: "h16" }, [
    ["5月30日の午後4時はどうでしたか", { date: ["5月30日"], time: ["午後4時"] }],
    ["日付を5/30にして16時台に合わせて確認したい", { date: ["5/30"], time: ["16時台"] }],
    ["6月6日の15時。いや、五月三十日の16時に変更。", { date: ["五月三十日"], time: ["16時"] }],
  ]);
add("time", "mall-window", ["マルート前で30代の正午を調査"], mall, "read.value",
  answer(at("09", 12, { age: 3, metric: "sum", range: [12, 14] }), "sum", 25),
  { time: "range:12-14", metric: "sum" }, [
    ["12時台から14時台までの累計を出したい", { time: ["12時台から14時台まで"], metric: ["累計"] }],
    ["正午から15時まで、人通りを合計すると？", { time: ["正午から15時まで"], metric: ["合計"] }],
    ["12:00～15:00の総数はどれくらいになるかな", { time: ["12:00～15:00"], metric: ["総数"] }],
  ]);
add("time", "period-mean", ["マルート前で30代の正午を選んだ"], mall, "read.value",
  answer(at("09", 12, { age: 3, metric: "mean", range: [12, 13] }), "mean", 8.5, "件/時"),
  { time: "range:12-13", metric: "mean" }, [
    ["12時台から13時台まで、1時間あたりの平均を知りたい", { time: ["12時台から13時台まで"], metric: ["平均"] }],
    ["12:00から14:00の時間平均を計算して", { time: ["12:00から14:00"], metric: ["平均"] }],
    ["正午から13時台までの2時間を平均してみて", { time: ["正午から13時台まで"], metric: ["平均"] }],
  ]);
add("time", "missing-record", ["中央通りの午後1時の件数を表示"], street, "read.value",
  lookup(at("20", 14), null), { time: "h14" }, [
    ["14時台にもデータが入っていますか", { time: ["14時台"] }],
    ["その次の1時間の数字を確認したい", { time: ["次の1時間"] }],
  ]);
add("time", "valid-zero", ["中央通りの13時台は298件"], street, "read.value",
  lookup(at("20", 15), 0), { time: "h15" }, [
    ["午後3時台の観測件数も調べたい", { time: ["午後3時台"] }],
    ["15時はゼロなのか記録がないのか知りたい", { time: ["15時"] }],
  ]);
add("time", "end-unknown", ["市民プラザの今日の午前11時を表示"], plaza, "read.value",
  ask(plaza, "endHour"), { time: "UNKNOWN", metric: "sum" }, [
    ["午後5時から合計で出してもらえる？", { time: ["午後5時から"], metric: ["合計"] }],
    ["14時台からの累計を確認しておきたい", { time: ["14時台から"], metric: ["累計"] }],
  ]);

// Context (20): retractions, retained conditions and removal of a restriction.
const pastAge = at("07", 18, { day: past, age: 3 });
add("context", "keep-past-age", ["南北自由通路の6月6日", "30代の18時台に絞る"], pastAge, "read.value",
  lookup(at("16", 18, { day: past, age: 3 }), 6), { place: "16" }, [
    ["場所はユウタウンに変えることにした", { place: ["ユウタウン"] }],
    ["フェリオで。訂正、ユウタウンで調べたい。", { place: ["ユウタウン"] }],
    ["ユウタウンについても同じ絞り込みでお願い", { place: ["ユウタウン"] }],
  ]);
add("context", "age-correction", ["マルート前の13時台", "40代の人通り"], at("09", 13, { age: 4 }), "read.value",
  lookup(at("09", 13, { age: 3 }), 12), { age: "3" }, [
    ["20代でどうかな。あ、やっぱり30代にしてください。", { age: ["30代"] }],
    ["年代を30代に訂正します、他はそのままで", { age: ["30代"] }],
    ["40代じゃなくて30代が知りたかった", { age: ["30代"] }],
  ]);
add("context", "clock-correction", ["中央通りの12時を選択", "全属性を表示"], at("20", 12), "read.value",
  lookup(street, 298), { time: "h13" }, [
    ["14時にして。やっぱり13時台の方を。", { time: ["13時台"] }],
    ["15時、じゃなくて午後1時台でお願いします", { time: ["午後1時台"] }],
    ["正午から1時間進めた値だけを見たい", { time: ["1時間進めた"] }],
  ]);
add("context", "remove-age", ["市民プラザを今日の11時にして", "20代に絞る"], at("14", 11, { age: 2 }), "read.value",
  lookup(plaza, 73), { age: "CLEAR" }, [
    ["20代に限るのはやめて全体を表示してほしい", { age: ["20代に限るのはやめて"] }],
    ["地点も時刻もそのまま、年齢の条件を消して", { age: ["年齢の条件を消して"], place: ["地点"], time: ["時刻"] }],
    ["年齢制限なしの通過数を見せてもらえる？", { age: ["年齢制限なし"] }],
  ]);
const mallRange = at("09", 12, { age: 3, range: [12, 13], metric: "mean" });
add("context", "metric-correction", ["マルート前の30代", "12時から13時台まで平均で集計"], mallRange, "read.value",
  answer({ ...mallRange, metric: "sum" }, "sum", 17), { metric: "sum" }, [
    ["平均でお願いします。あ、やはりトータルで。", { metric: ["トータル"] }],
    ["平均のままにしよう。いや、時間範囲はそのままで合計に変更。", { metric: ["合計"], time: ["時間範囲はそのままで"] }],
    ["2時間の平均ではなく総数で集計したい", { metric: ["総数"] }],
  ]);
add("context", "clear-time", ["マルート前の30代", "12時から13時台まで合計で表示"], { ...mallRange, metric: "sum" }, "read.value",
  answer(at("09", 12, { age: 3, metric: "sum", range: [5, 23] }), "sum", 118),
  { time: "CLEAR" }, [
    ["年代はそのまま、時刻の絞り込みを解除して", { time: ["時刻の絞り込みを解除して"], age: ["年代はそのまま"] }],
    ["集計方法はそのまま時間帯だけ外したい", { time: ["時間帯だけ外したい"], metric: ["集計方法はそのまま"] }],
    ["時間の指定はなしに戻してもらえる？", { time: ["時間の指定はなしに戻して"] }],
  ]);
add("context", "missing-choice", ["マリエ富山の10時台", "男性を選択", "6月6日に変更"], at("11", 10, { age: 8, day: past }),
  "clarify", ask(at("11", 10, { age: 8, day: past }), "intent"), {}, [
    ["うーん、違うのにして", {}],
    ["さっきのやっぱり変更したいけど、ちょっと待って", {}],
  ]);

// Comparison (15): corresponding dates, ordinary days and discrete operands.
const bank = at("21", 10);
add("comparison", "bank-week", ["北陸銀行の今日の10時台を確認"], bank, "compare.difference",
  compare({ ...bank, baseline: "week" }, 20), { baseline: "week" }, [
    ["一週間前と件数でどのくらい差があるかな", { baseline: ["一週間前"] }],
    ["先週土曜日の数字を基準に増減を件数で見せて", { baseline: ["先週土曜日"] }],
    ["前週の同時刻との人通りの差を知りたい", { baseline: ["前週"] }],
  ]);
add("comparison", "plaza-usual", ["市民プラザの11時を見ている"], plaza, "compare.difference",
  compare({ ...plaza, baseline: "usual" }, 23), { baseline: "usual" }, [
    ["普段の土曜日に比べて何件多いのかな", { baseline: ["普段の土曜日"] }],
    ["いつもの同じ曜日との差を件数で調べてほしい", { baseline: ["いつもの同じ曜日"] }],
    ["これまで4回の土曜日の平均と何件差がある？", { baseline: ["これまで4回の土曜日の平均"] }],
  ]);
const ageAt11 = at("09", 11, { age: 3 });
add("comparison", "mall-pair", ["マルート前の30代、11時台に合わせた"], ageAt11, "compare.difference",
  compare({ ...ageAt11, pair: [11, 13] }, 9), { time: "pair:11,13", baseline: "pair" }, [
    ["11時台と13時台の件数差を見比べたい", { time: ["11時台と13時台"], baseline: ["11時台と13時台"] }],
    ["午前11時と午後1時の人通りだとどれだけ違う？", { time: ["午前11時と午後1時"], baseline: ["午前11時と午後1時"] }],
    ["11時 vs 13時の差を確認したいです", { time: ["11時 vs 13時"], baseline: ["11時 vs 13時"] }],
  ]);
add("comparison", "mall-plaza", ["マルート前の13時台で30代を表示"], at("09", 13, { age: 3 }), "compare.difference",
  compare(at("09,17", 13, { age: 3 }), 6), { place: "09,17" }, [
    ["マルート前と総曲輪フェリオの件数差を教えてほしい", { place: ["マルート前", "総曲輪フェリオ"] }],
    ["マルート前 vs フェリオで通行量は何件違う？", { place: ["マルート前", "フェリオ"] }],
    ["今の年代でマルートとフェリオの人通りを比べよう", { place: ["マルート", "フェリオ"], age: ["今の年代"] }],
  ]);
const unavailableWeek = at("20", 16);
add("comparison", "week-zero-baseline", ["中央通りの16時台に合わせてある"], unavailableWeek, "compare.rate",
  answer({ ...unavailableWeek, baseline: "week" }, "rate", null, "%", "comparisonCard"), { baseline: "week" }, [
    ["前週に比べて何％多いのか知りたい", { baseline: ["前週"] }],
    ["一週間前を基準に増加率を計算できるかな", { baseline: ["一週間前"] }],
    ["先週土曜日からの増減率をパーセントで出して", { baseline: ["先週土曜日"] }],
  ]);

// Forecast (10): source and chart switching, explicit unsupported filters.
const civic = at("14", 12);
add("forecast", "civic-prediction", ["市民プラザの正午の実測に合わせた"], civic, "read.value",
  lookup({ ...civic, forecast: true }, 234), { forecast: "true" }, [
    ["予測の方の数字に切り替えられる？", { forecast: ["予測"] }],
    ["実際に数えた方じゃなく、予測値を確認したい", { forecast: ["予測値"] }],
    ["同じ条件で何件と見込まれていたか教えて", { forecast: ["見込まれていた"] }],
  ]);
add("forecast", "forecast-back-count", ["中央通りの13時台の予測が表示されている"], { ...street, forecast: true },
  "read.value", lookup(street, 298), { forecast: "false" }, [
    ["そろそろ観測された実績を見ておこう", { forecast: ["実績"] }],
    ["予想でなく実測に戻してくれる？", { forecast: ["実測"] }],
    ["実際の通過件数の表示に切り替えたい", { forecast: ["実際の通過件数"] }],
  ]);
add("forecast", "prediction-chart", ["北陸銀行の10時台の観測値を表示"], bank, "read.series",
  series({ ...bank, forecast: true }, 234), { forecast: "true" }, [
    ["ここの見込みの推移をグラフにできる？", { forecast: ["見込み"] }],
    ["観測のグラフではなく予測の折れ線に変更", { forecast: ["予測"] }],
  ]);
const female = at("16", 15, { age: 9 });
add("forecast", "women-not-supported", ["ユウタウンの15時台", "女性に絞っている"], female, "read.value",
  ask(female, "attribute"), { forecast: "true", age: "9" }, [
    ["女性に絞った予測はいくつですか", { forecast: ["予測"], age: ["女性"] }],
    ["全体ではなく女性だけの予測件数を教えて", { forecast: ["予測"], age: ["女性"] }],
  ]);

// Chart (10): selected time, retained filters and peak selection.
add("chart", "hour-and-graph", ["市民プラザの12時台の人流を確認"], civic, "read.series",
  series(plaza, 73), { time: "h11" }, [
    ["グラフを開いて11時台のところに合わせて", { time: ["11時台"] }],
    ["午前11時の数字が分かるように折れ線を表示してほしい", { time: ["午前11時"] }],
    ["12時じゃなく11時。時間別のグラフで。", { time: ["11時"] }],
  ]);
add("chart", "retain-mall-filter", ["30代のマルート前、正午の通過数を調査"], mall, "read.series",
  series(mall, 5), {}, [
    ["その絞り込みのまま折れ線を開けますか", {}],
    ["今の条件の時間ごとの変化をグラフにしたい", {}],
    ["通過数の時間別の推移を見えるようにして", {}],
  ]);
const mallSum = at("09", 11, { age: 3, metric: "sum", range: [11, 14] });
add("chart", "peak-mall", ["11時から14時台のマルート前30代の合計を調べた"], mallSum, "rank.order",
  answer(at("09", 13, { age: 3, metric: "peak", range: [11, 14] }), "peak", 12, "件", "chart"), { metric: "peak" }, [
    ["この時間範囲で最大になる時刻をグラフで示して", { metric: ["最大"] }],
    ["この間のピークがどこか確認したい", { metric: ["ピーク"] }],
  ]);
add("chart", "ranking-now", ["北陸銀行の13時台の値を見ている"], at("21", 13), "rank.order",
  { ...answer(at("20,01", 13, { rankingArea: null }), "rank", 298, "件", "ranking"), leader: "20" }, {}, [
    ["今の時刻の全観測地点を多い順に並べて", { time: ["今の時刻"] }],
    ["この時間に一番にぎわっている地点を順位で調べたい", {}],
  ]);

// Analysis (10): explanation grounded in the same synthetic comparison,
// recommendation constrained to the already selected hours.
add("analysis", "reason-bank", ["北陸銀行の10時台を先週と比較済み"], { ...bank, baseline: "week" }, "explain.result",
  answer({ ...bank, baseline: "week" }, "explain", 120, "件", "evidence"), {}, [
    ["なぜこの時間帯は人通りが伸びたのか考えてほしい", {}],
    ["この増加の裏にありそうな理由を調べられる？", {}],
    ["差が生じた事情について何か分かることはある？", {}],
  ]);
add("analysis", "reason-plaza", ["市民プラザの11時台を前週と比較して見ている"], plazaWeek, "explain.result",
  answer(plazaWeek, "explain", 73, "件", "evidence"), {}, [
    ["ここで通過数が増えた理由が気になる", {}],
    ["この変化をどう解釈すればいいのかな", {}],
    ["増加の背景について考えられることを説明して", {}],
  ]);
add("analysis", "visit-mall", ["マルート前の30代", "12時から14時台までの通過数を集計"], at("09", 12, { age: 3, metric: "sum", range: [12, 14] }),
  "rank.order", answer(at("09", 13, { age: 3 }), "best", 12, "件", "recommendation"), {}, [
    ["その時間帯の中で1時間だけ下見する候補を決めたい", {}],
    ["この範囲からお客さんが一番多そうな1時間を選んで出店を試したい", {}],
  ]);
add("analysis", "short-street", ["中央通りの人通りを調べた", "13〜16時台を合計"], at("20", 13, { metric: "sum", range: [13, 16] }),
  "rank.order", answer(street, "best", 298, "件", "recommendation"), {}, [
    ["この範囲で一時間だけチラシを配るならいつが良いですか", {}],
    ["通過数の多さを基準に、この中から出店する1時間を提案して", {}],
  ]);

// Proportion (5): explicit share, actual change rate, ambiguous percentage.
add("proportion", "mall-samples", ["中央通りの13時台の通過数を表示"], street, "derive.proportion",
  share(street, 30, "個"), { ratio: "10" }, [
    ["人通りの10％を目安に試食を何個準備しようか", { ratio: ["10％"] }],
    ["通過した10人に1人分の試食品を用意するなら必要な個数は？", { ratio: ["10人に1人"] }],
  ]);
add("proportion", "plaza-rate", ["市民プラザの午前11時台の前週比較を表示"], plazaWeek, "compare.rate",
  answer(plazaWeek, "rate", 46, "%", "comparisonCard"), {}, [
    ["その増え方を率で表してくれる？", {}],
    ["件数差だけでなく増加した割合も知りたい", {}],
  ]);
add("proportion", "ambiguous-percent", ["北陸銀行の10時台を前週と比較している"], { ...bank, baseline: "week" }, "clarify",
  ask({ ...bank, baseline: "week" }, "intent"), { ratio: "8" }, [
    ["8パーセントだったら？", { ratio: ["8パーセント"] }],
  ]);

export const holdoutV3 = rows;
