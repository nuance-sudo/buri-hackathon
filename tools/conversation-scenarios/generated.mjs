// This module only knows the synthetic input table. It must not import the
// app's interpreter, its aggregation functions or either evaluation split.
export const siteNames = {
  "01": "親水広場", "07": "南北自由通路", "09": "マルート前", "11": "マリエ富山",
  "14": "市民プラザ", "17": "総曲輪フェリオ", "20": "中央通り", "21": "北陸銀行",
};
const dates = [6, 8, 9, 10, 11, 12, 13].map(d => "2026-06-" + String(d).padStart(2, "0"));
const hours = Array.from({ length: 19 }, (_, i) => i + 5);
function random(seed) {
  let n = seed;
  return upper => {
    n = (Math.imul(1664525, n) + 1013904223) >>> 0;
    return Math.floor(n / 4294967296 * upper);
  };
}

export function dataset(seed) {
  const draw = random(seed);
  const data = new Map();
  const key = (date, place, hour) => [date, place, hour].join("/");
  for (const [day, date] of dates.entries()) {
    for (const [site, place] of Object.keys(siteNames).entries()) {
      for (const hour of hours) {
        // Disjoint daily ranges catch stale dates even on age-filtered maps.
        const age20Count = 8 + 9 * day + (site + hour + seed) % 8;
        const age30Count = 5 + 20 * day + ((hour + site * 3 + seed) % 19);
        const passingCount = age20Count + age30Count + 20 + 40 * day + draw(10);
        data.set(key(date, place, hour), { passingCount, age20Count, age30Count,
          age40Count: passingCount - age20Count - age30Count });
      }
    }
  }
  const forecastValue = (date, place, hour) =>
    180 + (seed + Number(place) * 31 + hour * 7 + Number(date.slice(-2)) * 13) % 100;
  return {
    forecastValue,
    adjustCount: row => ({ ...row, ...data.get(key(row.observedDateJst, row.locationId, row.hourJst)) }),
    readings(state) {
      const span = state.metric === "sum" ? hours.filter(h => h >= state.from && h <= state.to) : [state.hour];
      return state.places.map(place => {
        const counts = span.map(h => {
          if (state.forecast) return forecastValue(state.date, place, h);
          const record = data.get(key(state.date, place, h));
          return record[state.age == null ? "passingCount" : "age" + state.age * 10 + "Count"];
        });
        const value = counts.reduce((sum, n) => sum + n, 0);
        if (!Number.isFinite(value)) throw Error("Missing synthetic reading");
        return { place, label: siteNames[place], value };
      });
    },
  };
}

const joinPlaces = state => state.places.map(p => siteNames[p]).join("と");
const describe = state => [
  "6月" + Number(state.date.slice(-2)) + "日", joinPlaces(state),
  state.age === null ? "全年代" : state.age * 10 + "代",
  state.metric === "sum" ? state.from + "〜" + state.to + "時台の合計" : state.hour + "時台",
].join("の");
const ask = value => ({ action: "ask", value });
const finish = decision => ({ action: "finish", decision });
const changeHour = hour => ({ action: "click", label: hour + "時台を表示" });
const units = readings => readings.map(r => r.label + "は" + r.value + "件").join("、");
const stateAt = (date, place, hour, age = null) => ({ date, places: [place], hour, age, metric: "hour" });

function templates(seed, world, place) {
  const draw = random(seed);
  const pick = items => items[draw(items.length)];

  const other = pick(Object.keys(siteNames).filter(p => p !== place));
  const date = pick(dates);
  const otherDate = pick(dates.filter(d => d !== date));
  const hour = 7 + draw(12);
  const age = pick([2, 3]);
  const age2 = age === 2 ? 3 : 2;
  const single = stateAt(date, place, hour);
  const filtered = { ...single, age };
  const next = { ...filtered, hour: hour + 1 };
  const pair = { ...filtered, places: [place, other] };
  const span = { ...single, metric: "sum", from: hour, to: hour + 2 };
  const moved = stateAt(otherDate, other, hour + 2, age);
  const today = stateAt(dates.at(-1), place, hour);

  const readings = world.readings;
  const common = { family: "generated", adjustCount: world.adjustCount, forecastValue: world.forecastValue, siteNames, setup: [] };
  const step = (skill, state, text, intent = "read.value", extra = {}) => ({
    skill, state, text, intent, readings: readings(state), ...extra,
  });
  const journey = (purpose, ...steps) => ({ ...common, id: "conversation-" + purpose, purpose, steps });
  const read = state => step("specify", state, describe(state) + "の通過数は？");
  const compare = step("compare", pair, describe(pair) + "を比較して", "compare.difference");
  const previous = readings({ ...today, date: dates[0] })[0].value;
  const current = readings(today)[0].value;
  const ratio = pick([3, 7, 12, 25]);
  const flyers = Math.ceil(readings(single)[0].value * ratio / 100);
  const interval = { ...span, age: 3 };
  const period = hours.filter(h => h >= interval.from && h <= interval.to)
    .map(h => stateAt(date, place, h, interval.age));
  const peak = period.reduce((a, b) => readings(a)[0].value >= readings(b)[0].value ? a : b);
  const fixed = [
    journey("lookup", read(single),
      step("add", filtered, age * 10 + "代だけだと？"),
      step("inherit", next, "じゃあ次の時間は？"),
      step("replace", { ...next, age: age2 }, age2 * 10 + "代に変えて"),
      step("clear", { ...next, age: null }, "年齢関係なく")),
    journey("compare", compare,
      step("reference", pair, "そっち", "clarify", { display: /どちら|どの地点/, readings: [] })),
    journey("revise", read(filtered),
      step("multiple", moved, describe(moved) + "に変更して"),
      step("correct", { ...moved, hour }, (hour + 1) + "時、やっぱり" + hour + "時台で")),
    journey("total", read(span),
      step("correct", span, "平均で。やっぱり合計で。")),
    journey("clarify", read(single),
      step("ambiguous", single, "昼過ぎに", "clarify", { display: /何時|時台を選/, readings: [] }),
      step("answer", { ...single, hour: 13 }, "午後一時")),
    journey("trend",
      step("baseline", today, siteNames[place] + "の" + hour + "時台を前週と比較", "compare.difference",
        { display: new RegExp((current - previous) + "件"), readings: [] }),
      step("reason", today, "なぜ増えた？", "explain.result",
        { delegate: today, display: new RegExp(previous + "件.*" + current + "件", "s") }),
      step("switch", { ...today, hour: hour + 1 }, (hour + 1) + "時のグラフを見せて", "read.series")),
    journey("limits", read(filtered),
      step("unavailable", filtered, "実際の来店人数は？", "unavailable",
        { display: /来店人数.*(分か|求め|わか|でき)/s, readings: [] })),
    journey("forecast", read(today),
      step("switch", { ...today, forecast: true }, "6月13日の予測", "read.value",
        { local: true, display: /予測/ }),
      step("inherit", { ...today, forecast: true, hour: hour + 1 }, (hour + 1) + "時も見せて",
        "read.value", { display: /予測/ })),
    journey("estimate", read(single),
      step("proportion", single, "通過数の" + ratio + "%にチラシを配るなら何枚？", "derive.proportion",
        { display: new RegExp(ratio + "[%％].*" + flyers + "枚", "s") })),
    journey("peak", read(interval),
      step("choose", peak, "1時間だけ現地調査するならどこで何時？", "rank.order",
        { delegate: { ...interval, metric: "hour" }, display: new RegExp(peak.hour + "時台.*最多", "s") })),
  ];
  const task = (purpose, states, goals, script, options = {}) => ({
    ...common, id: "goal-" + purpose, purpose, goals, scripts: [script],
    expectations: states.map(state => ({ state, readings: readings(state) })), ...options,
  });
  const question = state => ask(describe(state) + "の通過数は？");
  const answer = state => finish(units(readings(state)));
  const free = [
    task("lookup", [filtered], [describe(filtered) + "の延べ通過数を件数で知りたい。"],
      [question(filtered), answer(filtered)]),
    task("chart", [next], ["同じ地点・日付・年代で" + next.hour + "時台の通過数を調べたい。"],
      [changeHour(next.hour), answer(next)], {
        setup: [describe(filtered) + "のグラフを見せて"],
        scripts: [[changeHour(next.hour), answer(next)], [ask(next.hour + "時台は？"), answer(next)]],
      }),
    task("compare", [pair], [describe(pair) + "を比べて、両地点それぞれの延べ通過数を知りたい。"],
      [ask(compare.text), answer(pair)]),
    task("total", [span], [describe(span) + "の延べ通過数を調べたい。"],
      [question(span), answer(span)]),
    task("revise", [filtered, moved], [describe(filtered) + "は何件通ったか知りたい。",
      "調べたい条件が変わった。" + describe(moved) + "の延べ通過数を知りたい。"],
      [question(filtered), answer(filtered), question(moved), answer(moved)]),
    task("peak", [peak], [describe(interval).replace("の合計", "") + "のうち通過数が最多の1時間と件数を調べたい。"],
      [ask("最多の1時間は？"), changeHour(peak.hour), finish(peak.hour + "時台、" + units(readings(peak)))],
      { setup: [describe(interval) + "の通過数は？"], expectations: [{ state: peak, readings: readings(peak), peak: true }] }),
    task("forecast", [{ ...today, forecast: true }], ["同じ日・地点・時間に予測された延べ通過数を、単位を付けて知りたい。"],
      [ask("6月13日の予測"), answer({ ...today, forecast: true })], { setup: [describe(today) + "の通過数は？"] }),
    task("estimate", [single], ["表示中の通過数の" + ratio + "%にチラシを配りたい。端数を切り上げた必要枚数を見積もりたい。"],
      [ask("通過数の" + ratio + "%にチラシを配るなら何枚？"), finish(flyers + "枚")],
      { setup: [describe(single) + "の通過数は？"], expectations: [
        { state: single, readings: readings(single), answer: [{ value: flyers, unit: "枚" }] },
      ] }),
  ];
  return { fixed, free };
}


// Use a different draw for each purpose, with the same underlying city.
// Selection by purpose or style must not shift any of these draws.
export function generate(seed) {
  const world = dataset(seed);
  const locations = Object.keys(siteNames);
  const location = i => locations[(seed + 3 * i) % locations.length];
  const base = templates(seed, world, location(0));
  const samples = base.fixed.map((_, i) => i === 0 ? base : templates((seed + Math.imul(i, 0x9e3779b9)) >>> 0, world, location(i)));
  return {
    fixed: samples.map((batch, i) => batch.fixed[i]),
    free: base.free.map((_, i) => samples[i].free[i]),
  };
}
