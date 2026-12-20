// 固定質問のケース定義。小さな合成データ（conversation-fixture.mjs, fullDay:true）が前提。
// 各シナリオは会話をクリアした状態から開始する。answer は .msg-answer の表示テキストが全て含むべき部分文字列。
export const scenarios = [
  {
    id: "model",
    steps: [
      { text: "マルート前の17時を前週と比較", need: "direct", choice: "event", answer: ["20件多かった"] },
      { text: "何％増えた？", need: "rate", view: "event", choice: "analysis", operation: "rate", answer: ["20％増"] },
      { text: "試食を通過数の5％分用意するなら？", need: "share", view: "chart", choice: "analysis", operation: "share", answer: ["目安は6個"] },
      { text: "14時のグラフを見せて", need: "direct", choice: "chart", answer: ["14時台"] },
    ],
  },
  {
    id: "saturday",
    steps: [
      { text: "土曜日の富山駅の17時の人通り", need: "local", answer: ["17時台 ・ 全年代", "1,560件"] },
      { text: "先週の土曜日は？", need: "local", answer: ["1,300件"] },
      { text: "比較", need: "local", answer: ["2026-06-06・2026-06-13 ・ 17時台", "1,300件", "1,560件", "+260件"] },
    ],
  },
  {
    id: "week",
    steps: [
      { text: "2026/6/6の富山駅の人通り", need: "local", answer: ["5〜23時台 合計", "24,700件"] },
      { text: "翌週と比較", need: "local", answer: ["24,700件", "29,680件", "+4,980件"] },
    ],
  },
  {
    id: "forecast",
    steps: [
      { text: "6/13の駅前の予測と実測の比較", need: "local", answer: ["57,798件", "29,680件", "-28,118件"] },
      { text: "6/14の駅前の予測と実測の比較", need: "local", answer: ["実測が未到着"] },
      { text: "6/6の駅前の予測と実測の比較", need: "local", answer: ["予測が未発行"] },
    ],
  },
  {
    id: "weekday",
    steps: [
      { text: "富山駅南側の平日の平均", need: "local", answer: ["駅構内・南", "2,280件", "5/5日", "2026-06-08"] },
      { text: "平日平均", need: "local", answer: ["駅構内・南", "2,280件", "5/5日", "2026-06-08"] },
    ],
  },
];

// 配信版では基準日を固定し、実数は認証済み分析 API の応答から別計算する。
export const teamScenarios = [
  { id: "model", steps: [
    { ...scenarios[0].steps[0], text: "2026/12/19のマルート前の17時を前週と比較", answer: ["マルート前", "17時台"] },
    { ...scenarios[0].steps[1], answer: ["マルート前", "増減率"] },
    { ...scenarios[0].steps[2], answer: ["試食の目安"] },
    scenarios[0].steps[3],
  ] },
  { id: "saturday", steps: [
    { text: "2026/12/19の富山駅の17時の人通り", need: "local", answer: ["富山駅周辺", "17時台 ・ 全年代"] },
    { text: "先週の土曜日は？", need: "local", answer: ["富山駅周辺", "2026-12-12", "17時台"] },
    { text: "比較", need: "local", answer: ["富山駅周辺", "2026-12-12・2026-12-19 ・ 17時台"] },
  ] },
  { id: "week", steps: [
    { text: "2026/1/9の富山駅の人通り", need: "local", answer: ["富山駅周辺", "5〜23時台 合計"] },
    { text: "翌週と比較", need: "local", answer: ["富山駅周辺", "2026-01-09・2026-01-16"] },
  ] },
  { id: "forecast", steps: [
    { text: "2026/12/19の駅前の予測と実測の比較", need: "local", answer: ["富山駅周辺", "実測 − 予測"] },
    { text: "2026/12/12の駅前の予測と実測の比較", need: "local", answer: ["予測が未発行"] },
  ] },
  { id: "weekday", steps: [
    { text: "2026/12/19の富山駅南側の平日の平均", need: "local", answer: ["駅構内・南", "5/5日", "2026-12-14"] },
    { text: "平日平均", need: "local", answer: ["駅構内・南", "5/5日", "2026-12-14"] },
  ] },
];
