// Frozen before the first run. Independent labels from the synthetic observation table.
// Each question starts with the indicated map and history; no chaining across questions.
import { answer, ask, at, type Answer, type Category, type Conditions } from "./examples.js";

export const rows: { id: string; category: Category; base: Conditions; history: string[];
  text: string; intent: string; expected: Answer }[] = [];
function add(category: Category, base: Conditions, history: string,
  cases: [string, Answer, string?][]) {
  for (const [text, expected, intent = "read.value"] of cases)
    rows.push({ id: "new01-" + (rows.length + 1), category, base, history: [history], text, intent, expected });
}
const value = (c: Conditions, n: number | null) => answer(c, "lookup", n);
const series = (c: Conditions, n: number) => answer(c, "series", n, "件", "chart");
const diff = (c: Conditions, n: number) => answer(c, "difference", n, "件", "comparisonCard");
const rate = (c: Conditions, n: number | null) => answer(c, "rate", n, "%", "comparisonCard");
const week = (c: Conditions): Conditions => ({ ...c, baseline: "week" });
const day = "2026-06-06";
const street = at("20", 13), plaza = at("14", 11), bank = at("21", 10);
const m = (hour: number) => at("09", hour, { age: 3 });
const p = at("12", 16, { age: 4, day });
const sum = (c: Conditions, start: number, end: number): Conditions =>
  ({ ...c, metric: "sum", range: [start, end] });
const span = sum(m(11), 11, 14);
const partial = sum(m(13), 12, 14);

add("place", p, "6月6日の16時、CICで40代に絞った", [
  ["今度は同じ絞り込みでマリエ富山へ", value({ ...p, site: "11" }, 6)],
  ["フェリオのところにピンを移せますか", value({ ...p, site: "17" }, 6)],
  ["場所だけ北陸銀行前でお願いね", value({ ...p, site: "21" }, 6)],
  ["あの、中央通りに切り替えたいんですが", value({ ...p, site: "20" }, 6)],
  ["さっきと同じ日の同じ時間、アーバンプレイスで", value({ ...p, site: "02" }, 6)],
]);
add("place", street, "中央通りを午後1時に合わせた", [
  ["北口の東側にあるカメラは何件？", value(at("05", 13), 120)],
  ["北口西ではなく北口中央を選んで", value(at("04", 13), 120)],
  ["富山駅南口のロータリー横に移ってみて", value(at("10", 13), 120)],
  ["駅構内の南側を見せてもらえますか", value(at("06", 13), 120)],
  ["駅の地下道南口だけの数字が欲しい", value(at("08", 13), 120)],
  ["富山駅エリアを丸ごと足すと何件ですか", value(at("area:1", 13), 1560)],
  ["総曲輪エリア全体をまとめた件数にして", value(at("area:2", 13), 1680)],
]);
add("place", at("area:1", 10), "駅一帯の午前10時の集計を表示", [
  ["その中のシック単独だと？", value(at("12", 10), 120)],
  ["広域表示をやめてマルート前だけ残したい", value(at("09", 10), 120)],
  ["北口・西の一点に寄せてください", value(at("03", 10), 120)],
]);

add("time", street, "6月13日の中央通り13時を選択", [
  ["午後三時ちょうどの枠で", value(at("20", 15), 0)],
  ["一つ後の時間帯、14時台の実測は？", value(at("20", 14), null)],
  ["１３時から２時間進めるとどうなる？", value(at("20", 15), 0)],
  ["そこから一時間前に戻してほしい", value(at("20", 12), 120)],
  ["6/6 の 16:00 を選び直したい", value(at("20", 16, { day }), 0)],
  ["5月23日の朝9時台は何件だった？", value(at("20", 9, { day: "2026-05-23" }), 80)],
  ["五月十六日の正午の記録もお願い", value(at("20", 12, { day: "2026-05-16" }), 70)],
  ["先週の土曜の午後四時の実測だけ見たい", value(at("20", 16, { day }), 0)],
  ["午前１０時からの累計を出せますか", ask(street, "endHour")],
]);
add("time", m(13), "マルートで30代を午後1時に設定", [
  ["午前11時から午後2時までの合計は何件になる？", answer(sum(m(11), 11, 13), "sum", 20)],
  ["11時台〜14時台を全部足して", answer(span, "sum", 28)],
  ["正午から午後3時までを合算して", answer(sum(m(12), 12, 14), "sum", 25)],
  ["13:00から15:00までの平均を教えて", answer({ ...partial, metric: "mean", range: [13, 14] }, "mean", 10, "件/時")],
  ["11時台と12時台をひと続きにして1時間平均で", answer({ ...m(11), metric: "mean", range: [11, 12] }, "mean", 4, "件/時")],
  ["午後1時から何件通ったか合計を頼みます", ask(m(13), "endHour")],
]);

add("context", partial, "30代のマルート、正午から14時台の合計で選択時刻は13時", [
  ["年代を残して時間の条件だけリセットできる？", answer(sum(m(13), 5, 23), "sum", 118)],
  ["時間帯だけ指定なしに戻す。年齢はいじらないで", answer(sum(m(13), 5, 23), "sum", 118)],
  ["年代は解除しないで時刻の指定だけ外してね", answer(sum(m(13), 5, 23), "sum", 118)],
  ["時間の絞り込みは維持しつつ全年代に広げて", answer({ ...partial, age: null }, "sum", 360)],
  ["年代をクリア。時間帯はクリアしないで", answer({ ...partial, age: null }, "sum", 360)],
  ["日付も範囲も変えずにフェリオへ", answer({ ...partial, site: "17" }, "sum", 18)],
  ["同じ3時間を40代で再集計すると？", answer({ ...partial, age: 4 }, "sum", 18)],
  ["集計はそのままで場所だけ市民プラザにするね", answer({ ...partial, site: "14" }, "sum", 18)],
]);
add("context", plaza, "市民プラザで午前11時を表示", [
  ["14時と書いたけど本当は正午でした", value(at("14", 12), 120)],
  ["16時で。ごめん、午後5時に変更", value(at("14", 17), 120)],
  ["午後3時は取り消して午前9時で", value(at("14", 9), 120)],
  ["３０代で。いや、４０代で確認したい", value({ ...plaza, age: 4 }, 6)],
  ["女性ではなく男性のみを指定して", value({ ...plaza, age: 8 }, 6)],
  ["60代にして。訂正、50代にして", value({ ...plaza, age: 5 }, 6)],
  ["駅前と言ったのを取り消して千石町にする", value(at("26", 11), 120)],
  ["マリエ、じゃなくて駅の自由通路で", value(at("07", 11), 120)],
  ["6月6日の11時。訂正、5月23日の午前10時で", value(at("14", 10, { day: "2026-05-23" }), 80)],
  ["場所も時刻も同じで、性別を女性に", value({ ...plaza, age: 9 }, 6)],
  ["さっきの指定、やっぱり別のにしたいんだけど", ask(plaza, "intent"), "clarify"],
  ["[訂正] いや、まだ変更先を決めてない", ask(plaza, "intent"), "clarify"],
]);

add("comparison", street, "中央通りの13時の通過件数は298件", [
  ["中央通りと市民プラザで何件差がつく？", diff(at("20,14", 13), 178), "compare.difference"],
  ["北陸銀行と中央通りの開きは何件ですか", diff(at("21,20", 13), 178), "compare.difference"],
  ["中央通り vs 地下道南口、件数を比べて", diff(at("20,08", 13), 178), "compare.difference"],
  ["13時と15時では通行量にどれだけ差があるの", diff({ ...street, pair: [13, 15] }, -298), "compare.difference"],
  ["午後1時と午後4時の件数差を出そう", diff({ ...street, pair: [13, 16] }, -178), "compare.difference"],
  ["一週前の同じ時刻から何件伸びた？", diff(week(street), 45), "compare.difference"],
  ["先週と比較した通過数の差分をください", diff(week(street), 45), "compare.difference"],
]);
add("comparison", m(11), "マルートで30代の午前11時台を表示", [
  ["11時と正午の差だけ出してほしい", diff({ ...m(11), pair: [11, 12] }, 2), "compare.difference"],
  ["11時台と14時台を対比すると何件増えたの", diff({ ...m(11), pair: [11, 14] }, 5), "compare.difference"],
  ["午前11時から見て午後1時は何パーセント増えた？", rate({ ...m(11), pair: [11, 13] }, 300), "compare.rate"],
  ["マルートとユウタウンの差は何件かな", diff({ ...m(11), site: "09,16" }, 3), "compare.difference"],
]);
add("comparison", plaza, "市民プラザ11時の件数を見ている", [
  ["前週の同じ時間に比べ何件のプラス？", diff(week(plaza), 23), "compare.difference"],
  ["直近4回の同じ曜日の平均との差を確認", diff({ ...plaza, baseline: "usual" }, 23), "compare.difference"],
  ["普段に比べて何件違いますか", diff({ ...plaza, baseline: "usual" }, 23), "compare.difference"],
  ["先週より何％増えたかも教えて", rate(week(plaza), 46), "compare.rate"],
]);

const predicted = { ...plaza, forecast: true };
const female = at("21", 10, { age: 9 });
add("forecast", plaza, "6月13日の11時、市民プラザの実績を確認", [
  ["いま選択中のところ、予想では何件だった？", value(predicted, 234)],
  ["実績から予測へ表示を変えてください", value(predicted, 234)],
  ["同じ時刻の見通しの数字が見たい", value(predicted, 234)],
  ["午後4時の予測にして", value({ ...predicted, hour: 16 }, 234)],
  ["中央通りの予測グラフに移れる？", series({ ...predicted, site: "20" }, 234), "read.series"],
]);
add("forecast", predicted, "市民プラザ11時を予測で表示中", [
  ["予測はもういいので実績の件数を見たい", value(plaza, 73)],
  ["観測されたほうの値に切り替えよう", value(plaza, 73)],
  ["中央通りの午後1時の実測に戻してね", value(street, 298)],
]);
add("forecast", female, "北陸銀行の10時台を女性に限定", [
  ["女性だけにしたまま予想を出せる？", ask(female, "attribute")],
  ["10時台に女性が何人通る予測だったか教えて", ask(female, "attribute")],
]);

add("chart", street, "中央通りの午後1時台を選択", [
  ["ここを日内推移のグラフで見直したい", series(street, 298), "read.series"],
  ["選んだ地点で一日の折れ線をお願い", series(street, 298), "read.series"],
  ["午前10時を選択した状態の時系列が見たい", series(at("20", 10), 120), "read.series"],
  ["15時台に合わせてグラフを開けますか", series(at("20", 15), 0), "read.series"],
  ["今の時刻で全地点の通過数ランキングを作って", { ...answer(at("20,01", 13, { rankingArea: null }), "rank", 298, "件", "ranking"), leader: "20" }, "rank.order"],
]);
add("chart", m(14), "マルートの30代、午後2時を指定", [
  ["30代のまま時間別の様子を図にして", series(m(14), 8), "read.series"],
  ["さっきの条件のまま折れ線グラフを表示", series(m(14), 8), "read.series"],
  ["正午を選んで人流推移を表示してね", series(m(12), 5), "read.series"],
]);
const peak = answer({ ...span, hour: 13, metric: "peak" }, "peak", 12, "件", "chart");
add("chart", span, "マルート30代で11時台から14時台の合計を確認", [
  ["その間で通過数が最大なのは何時台なの", peak, "rank.order"],
  ["ここでの山は何時に来るのか見せて", peak, "rank.order"],
]);

for (const [base, count, name, texts] of [
  [week(plaza), 73, "市民プラザ11時", ["前週より増えている理由を考えてくれる？", "この伸びの要因を推測してほしい", "どうして先週より人が増えたんだろう"]],
  [week(street), 298, "中央通り13時", ["今見た差の背景を説明してもらえる？", "急に人通りが増えたのは何が効いたのかな", "この前週比からどんな解釈ができる？"]],
] as const) {
  for (const text of texts) add("analysis", base, name + "を前週と比較中", [
    [text, answer(base, "explain", count, "件", "evidence"), "explain.result"],
  ]);
}
add("analysis", span, "マルート30代で11時台から14時台を合計", [
  ["この中で一時間だけ現地調査するなら何時に行くべき？", answer(m(13), "best", 12, "件", "recommendation"), "rank.order"],
  ["最も通過数の多い1時間を選んで下見したい", answer(m(13), "best", 12, "件", "recommendation"), "rank.order"],
]);
add("analysis", sum(at("20", 11), 11, 13), "中央通り11〜13時台を合計", [
  ["この時間内で1時間だけ販売するならいつがいい？", answer(street, "best", 298, "件", "recommendation"), "rank.order"],
  ["一番人が多い一時間を出店候補として教えてください", answer(street, "best", 298, "件", "recommendation"), "rank.order"],
]);

add("proportion", bank, "北陸銀行の10時台を表示", [
  ["通過件数の25パーセントは何件になる？", answer(bank, "multiply", 30, "件", "parameterCard"), "derive.proportion"],
  ["通行人の5%にチラシを配るなら何枚要るの", answer(bank, "multiply", 6, "枚", "parameterCard"), "derive.proportion"],
]);
add("proportion", week(plaza), "市民プラザの11時台を先週と比較した", [
  ["その差を増減率に置き換えて", rate(week(plaza), 46), "compare.rate"],
  ["何パーセント伸びた計算になるの？", rate(week(plaza), 46), "compare.rate"],
  ["それを15％でお願い", ask(week(plaza), "intent"), "clarify"],
]);
