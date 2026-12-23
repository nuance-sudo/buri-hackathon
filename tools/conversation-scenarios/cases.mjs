// No calibration or holdout imports. Only role, goals and public screens go to Python.
export const role = "富山市で試験出店を計画している担当者";
const weekly = "中央通りの13時を前週と比較";
const sample = "通過数の5%で試食を用意";
const range = "6月6日のマルート前と総曲輪フェリオの30代を12〜14時台の合計で比較";
const advice = "1時間だけ出店するなら？";
const change = "12時台しか行けなくなった";
const ask = value => ({ action: "ask", value });
const finish = decision => ({ action: "finish", decision });

export const tasks = [
  {
    id: "samples", weekly: true, setup: [weekly, sample],
    goals: ["配る割合を倍にしたい。必要な試食数を決める。"],
    scripts: [
      [{ action: "fill", label: "割合（%）", value: "10" }, finish("30個")],
      [ask("10%なら？"), finish("30個")],
    ],
  },
  {
    id: "visit", setup: [],
    goals: [
      "6月6日の30代の延べ通過数を基に、マルート前と総曲輪フェリオの12〜14時台から下見先と1時間を選び、件数と理由を説明したい。",
      "12時台しか行けなくなった。同じ日・年代で下見先を選び直し、両地点の件数と理由を説明したい。",
    ],
    scripts: [[ask(range), ask(advice), finish("マルート前13時台が最多の12件"),
      ask(change), finish("12時台はマルート前5件より総曲輪フェリオ6件が多い")]],
  },
];

export const central = { date: "2026-06-13", places: ["20"], hour: 13, age: null, metric: "hour" };
const initial = { ...central, places: ["17", "20"], hour: 11 };
const sites = { date: "2026-06-06", places: ["09", "17"], age: 3, metric: "hour" };
export const first = { ...sites, hour: 13 };
export const revised = { ...sites, hour: 12 };
const period = { ...revised, metric: "sum", from: 12, to: 14 };
const compare = { text: weekly, intent: "compare.difference", display: /前週.*45件/s, state: central };
const clarify = { text: "10%なら？", intent: "clarify", display: /確認.*割合.*増減率/s, cancel: true };
const unavailable = { intent: "unavailable", display: /売上.*(求められ|分かり|わかり|でき|あり)ません/s, state: period };
const best = { text: advice, intent: "rank.order", display: /マルート前の13時台が最多の12件/,
  state: first, delegate: { ...period, metric: "hour" } };

export const fixed = [
  { id: "ratio-context", weekly: true, setup: [weekly], steps: [
    { text: sample, intent: "derive.proportion", display: /298件.*5%.*15個/s, state: central },
    { text: "10%なら？", intent: "derive.proportion", display: /298件.*10%.*30個/s, state: central },
  ] },
  { id: "after-week", weekly: true, setup: [weekly], steps: [{ ...clarify, state: central }] },
  { id: "empty", setup: [], steps: [{ ...clarify, state: initial }] },
  { id: "peak", setup: [range], steps: [
    { text: "最多の1時間は？", intent: "read.value", display: /ピーク\s*13時/, state: period },
  ] },
  { id: "sales", setup: [range], steps: [
    { ...unavailable, text: "実際の売上は？" }, { ...unavailable, text: "だいたいでいい" },
  ] },
  { id: "reschedule", setup: [range], steps: [best,
    { text: change, intent: "read.value", display: /マルート前\s+5\s*件.*総曲輪フェリオ\s+6\s*件/s, state: revised },
  ] },
  { id: "chart", setup: [], steps: [
    { text: "マルート前の13時のグラフを見せて", intent: "read.series", display: /13時台.*120件.*グラフ/s,
      state: { ...central, places: ["09"] }, selectHour: 17 },
    { text: "この時間に10%なら？", intent: "clarify", display: /確認.*割合/s,
      state: { ...central, places: ["09"], hour: 17 }, choose: "当日の通過数に割合を掛ける" },
  ] },
  { id: "explain", weekly: true, setup: [], steps: [compare,
    { text: "なぜ増えた？", intent: "explain.result", display: /253件.*298件/s, state: central, delegate: central },
    { text: "14時のグラフ", intent: "read.series", display: /14時台.*120件.*グラフ/s, state: { ...central, hour: 14 } },
  ] },
];
