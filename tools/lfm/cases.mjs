// These are independent probes with known preceding states, not a replay of production logs.
const view = (place, day = 24, hour = 11, age = null) => ({
  places: place.split("+"), day, hour, age,
});
const a = view("09"), b = view("04"), c = view("20"), pair = view("09+04");
const groups = [
  ["place", [a, b], "place:09", ["その比較", "どっちが多い？", "どちらが多い？", "二つの人通りにどれくらい開きがある？"]],
  ["place", [b, a], "place:04", ["どっちが多い？", "さっきの場所と比較"]],
  ["date", [a, view("09", 23)], "date:24", ["その比較", "どっちが多い？", "どちらが多い？"]],
  ["hour", [a, view("09", 24, 18)], "hour:11", ["その比較", "どっちが多い？", "朝と今はどれだけ違う？"]],
  ["reference", [a, b, c], "place:09", ["最初と今を比較", "最初に見たとことここならどっちが多い？"]],
  ["reference", [a, b, c], "place:04", ["直近の2地点を比較", "ひとつ前に見た場所と比べたい"]],
  ["switch", [a], "previous", ["前日は？", "その一日前の人数を見たい"]],
  ["date", [a], "date:23", ["前日と比べて", "ここって一日前とどれだけ違う？"]],
  ["continue", [a, b, pair], "previous", ["前日は？", "同じ2地点で一日前を見せて"]],
  ["continue", [pair, view("09+04", 23)], "age:30", ["30代は？", "両方とも30代だけに絞って"]],
  ["switch", [pair, { ...c, manual: true }], "previous", ["前日は？"]],
  ["keep", [a], "keep", ["ここの通過数は？"]],
  ["abstain", [a], "none", ["どっちが多い？"]],
  ["abstain", [a, { ...b, manual: true }], "none", ["どっちが多い？"]],
  ["abstain", [a, b, c], "none", ["その二つを比較して"]],
  ["abstain", [a, b], "none", ["イベントの影響を説明して", "雨の日だけにして"]],
  // A valid but deliberately unsupported composite action. Never count this as a hit for "none".
  ["compound", [a, b, c], "place:09+day:23+hour:18", ["最初と今の場所、昨日の18時ならどっちが多かった？"]],
];

export function cases(reverse = false) {
  return groups.flatMap(([category, history, expected, texts]) =>
    texts.map(text => ({ category, expected, request: { history, text, reverse } })));
}
