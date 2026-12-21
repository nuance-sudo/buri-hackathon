import { answer, at, group } from "./examples.js";

// Separate from the ten v2 regression questions. Keep these groups out of
// prompt tuning. Labels are hand-written for the synthetic replay fixture.
const riverside = at("01", 9, { baseline: "week" });
const station = at("06", 17, { baseline: "week" });
const noon = at("14", 10, { range: [10, 11], metric: "sum" });
const evening = at("09", 13, { range: [13, 14], metric: "sum", age: 3 });
export const analysisHoldout = [
  ...group("analysis", "riverside-morning", ["親水広場の9時台", "前週との差を見せて"], riverside,
    "explain.result", answer(riverside, "explain", 120, "件", "evidence"), [
      "この時間だけ通過数が多く見える理由は？", "前の土曜から増えたのはなぜですか",
    ]),
  ...group("analysis", "station-afternoon", ["駅構内の南側で17時台を先週と比較"], station,
    "explain.result", answer(station, "explain", 120, "件", "evidence"), [
      "この増え方の背景が気になります", "先週との差にはどんな要因がありそう？",
    ]),
  ...group("analysis", "plaza-short-sale", ["市民プラザを選択", "10時から11時台の合計"], noon,
    "rank.order", answer(at("14", 10), "best", 120, "件", "recommendation"), [
      "販売を一時間だけ試すなら何時を選ぶ？", "この間で1時間だけ下見するならいつにしよう",
    ]),
  ...group("analysis", "age-afternoon", ["マルート前の30代", "13時台と14時台の合計"], evening,
    "rank.order", answer(at("09", 13, { age: 3 }), "best", 12, "件", "recommendation"), [
      "この条件で1時間のみ出店するならおすすめは？", "下見に一時間だけ使うならいつにする？",
    ]),
].map(row => ({ ...row, split: "holdout" as const }));
