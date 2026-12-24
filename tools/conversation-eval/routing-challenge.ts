// Hand-labelled after freezing the routing predicates; no generated paraphrase groups.
import { answer, ask, at, type Answer, type Category } from "./examples.js";

const base = at("20", 13);
const lookup = (site: string, hour: number, n: number | null = 120) => answer(at(site, hour), "lookup", n);
const pair = (first: number, second: number, n: number) =>
  answer({ ...base, pair: [first, second] }, "difference", n, "件", "comparisonCard");
const week = answer({ ...base, baseline: "week" }, "difference", 45, "件", "comparisonCard");
const questions: [Category, string, Answer, string?][] = [
  ["time", "午後3時台を表示願います", lookup("20", 15, 0)],
  ["time", "午前9時スタートで合計してほしい", ask(base, "endHour")],
  ["time", "12時から14時まで合計何件？", answer({ ...base, hour: 12, metric: "sum", range: [12, 13] }, "sum", 418)],
  ["time", "朝の8時、あ、やはり夕方の5時でお願いします", lookup("20", 17)],
  ["context", "正午と書いたのは間違い、午後2時が正しいです", lookup("20", 14, null)],
  ["context", "18時と言ったのは撤回、17時で頼む", lookup("20", 17)],
  ["context", "15時じゃなくて16時の通過件数ね", lookup("20", 16)],
  ["context", "ええと10時で。いや、11時だった", lookup("20", 11)],
  ["context", "さっきの場所で今度は60代の人だけ", answer({ ...base, age: 6 }, "lookup", 6)],
  ["context", "20代と打っちゃったけど30代に直したい", answer({ ...base, age: 3 }, "lookup", 6)],
  ["context", "年齢も場所も触らずに時刻を15時へ", lookup("20", 15, 0)],
  ["context", "やっぱり変更先はまだ未定です", ask(base, "intent"), "clarify"],
  ["place", "市民プラザまで地図を移動して", lookup("14", 13)],
  ["place", "マルートではなくフェリオを映してほしい", lookup("17", 13)],
  ["place", "CICって書いたのは間違いで、北陸銀行です", lookup("21", 13)],
  ["place", "マリエを取り消して市民プラザを表示して", lookup("14", 13)],
  ["comparison", "13時と17時の通過件数の差を教えてね", pair(13, 17, -178), "compare.difference"],
  ["comparison", "正午に対して13時は何件増えたの", pair(12, 13, 178), "compare.difference"],
  ["comparison", "前の週の同じ曜日と比べた差を知りたい", week, "compare.difference"],
  ["comparison", "七日前の同時刻からどれだけ変わった？", week, "compare.difference"],
  ["forecast", "午後1時の予測値を見せてくれるかな", answer({ ...base, forecast: true }, "lookup", 234)],
  ["forecast", "実測はやめて予測のほうを表示", answer({ ...base, forecast: true }, "lookup", 234)],
  ["chart", "ここの人通りを折れ線グラフにできる？", answer(base, "series", 298, "件", "chart"), "read.series"],
  ["chart", "推移のグラフをマルートでお願い", answer(at("09", 13), "series", 120, "件", "chart"), "read.series"],
];
export const challenge = questions.map(([category, text, expected, intent = "read.value"], i) => ({
  id: "routing-" + (i + 1), category, text, base, history: ["中央通りの13時台を表示中"], expected, intent,
}));
