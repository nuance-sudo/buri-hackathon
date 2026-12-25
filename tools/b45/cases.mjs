// Synthetic dialogues only. The optional third column commits a fixture state
// for the next turn. An unanswered clarification never changes that history.
const latest = "2026-06-13", previous = "2026-06-12", today = "2026-06-14";
const view = (places, extra) => ({ places, date: latest, hour: 11, age: null, ...extra });

const dialogues = [
  [
    ["マルート前ってどのくらい人が通る？", "show:09", view(["09"])],
    ["表示の日とその前日で差はあるかな", "date:" + previous, view(["09"], { compareDate: previous })],
    ["総曲輪でも同じようにお願い", "repeat:17", view(["17"], { compareDate: previous })],
    ["今度は最初の場所とここを比べたい", "pair:09:17", view(["09", "17"])],
    ["両方とも今日に切り替えてみて", "today"],
  ],
  [
    ["市民プラザの人出を見よう", "show:14", view(["14"])],
    ["次に中央通りはどう？", "show:20", view(["20"])],
    ["千石町通りの通行量も知りたい", "show:26", view(["26"])],
    ["最初に見た場所と今の場所、どっちが多い？", "pair:14:26", view(["14", "26"])],
    ["いや、二つ目のところと", "pair:20:26"],
  ],
  [
    ["マリエ富山の様子を教えて", "show:11", view(["11"])],
    ["じゃあアーバンプレイスは？", "show:02", view(["02"])],
    ["マルート前に移ろう", "show:09", view(["09"])],
    ["ひとつ前に見た所とここを並べてみて", "pair:02:09", view(["02", "09"])],
    ["あ、マリエのことだよ", "pair:11:09"],
  ],
  [
    ["親水広場を見せてもらえる？", "show:01", view(["01"])],
    ["今度は駅の北側が気になる", "ask:north"],
    ["北口の中央のことだよ", "show:04", view(["04"])],
    ["先に見た広場とこっち、通る人の数を比べたい", "pair:01:04"],
  ],
  [
    ["中央通りを通る人はどれくらい？", "show:20", view(["20"])],
    ["若い人に限ったらどうなるかな", "ask:age"],
    ["それなら20代だけでお願い", "age:2"],
  ],
  [
    ["総曲輪フェリオとSOGAWA BASEで人通りを比べて", "pair:17:19", view(["17", "19"])],
    ["なんでこんなに違うのかな", "reason"],
    ["この日、近くで何か催しがあった？", "event"],
  ],
  [
    ["CICビルの人通りから見てみよう", "show:12", view(["12"])],
    ["続いてマルート前も見たいな", "show:09", view(["09"])],
    ["その二か所を比較すると？", "pair:12:09", view(["12", "09"])],
    ["二か所とも表示の一日前に戻して", "previous", view(["12", "09"], { date: previous })],
    ["30代の人だけにして比べてみて", "age:3"],
  ],
];

export const cases = dialogues.flatMap((turns, i) => {
  const history = [];
  return turns.map(([text, id, next], j) => {
    const body = { b45: true, phase: "submit", today, text, history: history.length ? [...history] : [view([])] };
    const prior = turns[j - 1]?.[1];
    if (prior?.startsWith("ask:")) body.pending = prior;
    if (next) history.push(next);
    return { group: i + 1, turn: j + 1, text, id, body };
  });
});
