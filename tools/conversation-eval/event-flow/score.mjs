import { readFileSync } from "node:fs";
import { cameraNames } from "../../../dist/conversation/assist.js";

const cases = readFileSync(new URL("cases.tsv", import.meta.url), "utf8")
  .trim().split(/\r?\n/).slice(1).map(line => line.split("\t"));
const traces = JSON.parse(readFileSync(process.argv[2] === "-" ? 0 : process.argv[2], "utf8"));
if (cases.length !== 48 || traces.length !== cases.length) {
  throw new Error("48 operations required");
}

// Independent day constants, so reordering or duplicating a fixture day fails.
const dayBase = { "0524":10, "0525":17, "0526":24, "0531":31, "0601":38, "0602":45,
  "0606":100, "0613":59, "0919":66, "0920":73, "0926":80, "0927":87 };
const names = { 山王: "山王まつり", 富山: "富山まつり", ガウディ: "ガウディ展" };
const placeName = id => cameraNames[Number(id) - 1];
const includesDay = (screen, date) => {
  const month = Number(date.slice(0, 2));
  const day = Number(date.slice(2));
  return new RegExp(`(?:^|[^0-9])0?${month}[-/月]0?${day}(?![0-9])`).test(screen);
};

// Recompute the expected values from the fixture specification, independent of the UI.
function hourly(date, place, hour, age) {
  if (date === "0613" && place === "20" && hour === 14) return null;
  if (date === "0613" && place === "20" && hour === 15) return 0;
  let value = dayBase[date] + Number(place) * 3 + hour;
  if (date === "0613" && ["17", "09"].includes(place) && hour >= 16 && hour <= 18) value = hour + 103;
  if (date === "0531" && place === "20" && hour === 17) value = 500;
  return age === 2 ? Math.floor(value / 4) : value;
}

function total(date, place, time, age) {
  const [from, to = from] = time.split("-").map(Number);
  let sum = 0;
  for (let h = from; h <= to; h++) {
    const value = hourly(date, place, h, age);
    if (value === null) return null;
    sum += value;
  }
  return sum;
}

const peak = Array.from({ length: 19 }, (_, i) => i + 5)
  .sort((a, b) => hourly("0531", "20", b, null) - hourly("0531", "20", a, null))[0];
const hasCount = (screen, value) => new RegExp(`(?:^|[^0-9])${value}件`).test(screen);
const same = (state, expected) => state && state.days?.join() === expected.days.join()
  && state.places?.join() === expected.places.join() && state.time === expected.time
  && state.age === expected.age && !state.forecast;

let previousId, turn, clicked, peakShown;
const results = cases.map(([id, , , input, event, date, prior, site, span, attribute], index) => {
  const trace = traces[index];
  if (id !== previousId) {
    previousId = id;
    turn = 0;
    clicked = undefined;
    peakShown = undefined;
  }
  turn++;
  const key = id + "." + turn;
  const screen = (trace.answer ?? "").normalize("NFKC")
    .replace(/(\d),(?=\d{3})/g, "$1").replace(/\s+/g, " ")
    .replace(/(\d)\s+件/g, "$1件");
  if (trace.id !== id || trace.input !== input) throw new Error("Operation order changed at " + key);
  const changes = trace.changes ?? [];
  const problems = [];
  const check = (pass, reason) => { if (!pass) problems.push(reason); };
  if (trace.site) clicked = trace.site;
  const places = site === "-" ? [] : site === "選択地点" ? [clicked] : site.split(",");
  const days = date === "未選択" ? ["0531", "0601", "0602"] : date.split(",");
  if (prior !== "-") days.push(prior);
  const time = key === "M06.1" ? "peak" : span === "直前ピーク" ? String(peak) : span;
  const age = attribute === "20代" ? 2 : null;
  const expected = { days, places, time, age };
  const preview = date === "未選択" || key === "M10.1";
  const explanation = ["M08.3", "M09.2", "M09.3"].includes(key);
  const noMap = preview || explanation;
  const untested = trace.skipped || !Array.isArray(trace.changes) || !Array.isArray(trace.errors)
    || typeof trace.screen !== "string" || !trace.screen.trim() || !screen.trim();
  const actualMap = id === "S08" ? { ...expected, days: [date] } : expected;
  const validMap = state => same(state, actualMap) && state.event?.includes(names[event])
    && (time !== "peak" || state.hour === peak)
    && state.view === (places.length === 2 ? "compare" : "chart");
  const wrongUpdate = changes.some(change => noMap || !validMap(change));
  const confirmation = !preview && /(?:日付|実測日|地点|時間|条件|候補).{0,20}(?:指定してください|選んでください|選択してください|選択待ち|確認してください)|何を調べますか|どの(?:日|地点)|地点B.{0,8}選択|手動で選ぶ|年代か性別を1つ選択|複数日は「地点」か「比較」で確認|調べたい地点のボタンを押してください/.test(trace.screen)
    && !(/指定地点 · .+?時台\s+延べ通過数/.test(screen) && !/比較|どっち|比べ/.test(input));

  check(screen.includes(names[event]), "現在のイベント表示");
  const stale = Object.keys(dayBase).filter(day => !days.includes(day));
  check(!stale.some(day => includesDay(screen, day)), "対象外の日付が残存");
  check(!Object.values(names).some(name => name !== names[event] && screen.includes(name)), "別イベントが残存");
  if (places.length) {
    check(screen.includes(" · " + places.map(placeName).join("、") + " "), "回答の地点");
    const hours = span === "直前ピーク" ? String(peak) : span.replace("-", "〜");
    check(screen.includes(" · " + (age === null ? "全体" : "推定20代") + " · " + hours + "時台"), "回答の属性・時間");
  }
  if (!preview && !explanation) check(days.every(d => includesDay(screen, d)), "回答の日付");
  if (turn > 1) {
    check(JSON.stringify(trace.before) === JSON.stringify(traces[index-1].state), "直前状態");
  }
  check(!trace.errors?.length, "画面エラー");
  check(!wrongUpdate, "誤更新");
  check(!confirmation, "不要な確認");
  if (preview) {
    check(days.every(day => includesDay(screen, day)), "開催日");
    if (places.length) check(screen.includes(placeName(places[0])), "地点");
  } else {
    check(validMap(trace.state), "確定条件");
    if (!explanation) check(changes.length === 1, "更新回数");
  }
  const values = [];
  if (explanation) {
    const subject = { "M08.3": /因果|影響|要因|原因/, "M09.2": /目的|来場|祭り/, "M09.3": /実人数|重複|ユニーク/ };
    check(subject[key].test(screen) && /不明|できません|できない|わかりません|分かりません|わからない|分からない|算出不可|判断不可/.test(screen)
      && !/(?:断定|算出|判断|特定|区別|把握)でき(?:ます|る(?:。|$))/.test(screen), "説明");
    if (key === "M08.3") check(/同日|開催/.test(screen), "開催と因果の区別");
  } else if (!preview) {
    if (prior === "-") {
      // A single-day answer must not keep the previous turn's comparison result.
      check(!/比較日|差\s*[+-−]?\d+件/.test(screen), "古い比較結果");
    }
    if (key === "M06.1") {
      peakShown = Number(screen.match(/(?:ピーク|最多)[^0-9]{0,16}(\d{1,2})時台/)?.[1]
        ?? screen.match(/(\d{1,2})時台\s+500件/)?.[1]) || null;
      check(peakShown === peak, "ピーク時台");
    }
    if (site === "選択地点") check(clicked === "08", "会場の最寄り地点");
    for (const day of days) {
      if (id === "S08" && day === prior) continue;
      for (const place of places) {
        const count = total(day, place, time === "peak" ? String(peak) : time, age);
        values.push(count);
        if (count === null) {
          check(/欠測/.test(screen) && !hasCount(screen.replace(/欠測は0件と区別します。?/g, ""), 0), "欠測");
        } else {
          if (days.length > 1) {
            const month = Number(day.slice(0, 2));
            const dateNumber = Number(day.slice(2));
            const label = `0?${month}[-/月]0?${dateNumber}日?`;
            check(new RegExp(label + "[^0-9]{0,12}" + count + "件").test(screen), "日別の対応");
          }
          if (places.length > 1) {
            check(new RegExp(placeName(place) + "[^0-9]{0,12}" + count + "件").test(screen), "地点別の対応");
          }
          check(hasCount(screen, count), `${day} ${place} ${count}件`);
        }
      }
    }
    // These totals are specified verbatim in cases.tsv, independent of the generator.
    if (id === "S01" || id === "S08") check(hasCount(screen, 360), "指定の360件");
    if (id === "S07") check(!screen.includes("欠測"), "実測ゼロ");
    if (id === "S08") {
      check(/比較日 2026-06-06 欠測 比較不可/.test(screen), "欠測した比較日");
    } else if (prior !== "-") {
      const difference = values[0] - values[1];
      const signed = (difference > 0 ? "+" : "") + difference;
      check(screen.replace(/\s/g, "").includes("差" + signed + "件"), "符号付き差");
    }
    if (days.length > 1) {
      check(days.every(day => includesDay(screen, day)), "日別表示");
    }
    if (places.length === 2) {
      check(places.every(place => screen.includes(placeName(place))), "地点別表示");
      const winner = values[0] > values[1] ? places[0] : places[1];
      if (values[0] !== values[1]) check(screen.includes(placeName(winner) + "が多い"), "比較結果");
      if (key === "M03.3") check(/昼と同じ|昼と同様|順位は同じ|同順位|同じ傾向/.test(screen), "昼との順位照合");
    }
  }
  const peakInherited = span === "直前ピーク" ? !!peakShown && trace.state?.time === String(peakShown) : undefined;
  if (peakInherited === false) problems.push("ピーク継承");
  if (untested) problems.push("未実施");
  return { id, turn, input, pass: !problems.length, problems, expected, values, wrongUpdate,
    confirmation, untested: !!untested, peakShown, peakInherited };
});

const conversations = results.filter(row => row.id.startsWith("M"));
const firstFailure = {};
for (const row of results) {
  if (!row.pass) firstFailure[row.id] ??= row.turn;
}
const summary = {
  standalone: results.filter(row => row.id.startsWith("S") && row.pass).length,
  turns: conversations.filter(row => row.pass).length,
  complete: conversations.filter(row => row.turn === 4 && !firstFailure[row.id]).length,
  wrongUpdates: results.filter(row => row.wrongUpdate).length,
  confirmations: results.filter(row => row.confirmation).length,
  untested: results.filter(row => row.untested).length,
  firstFailure,
  peak: { expected: peak, shown: results[20].peakShown, inherited: results.slice(21, 23).map(row => row.peakInherited) },
};
console.log(JSON.stringify({ summary, results }, null, 2));
