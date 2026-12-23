// Evaluation-only two-stage selection from original text.
import { fields, meaning, question, checked, answers } from "./span-questions.mjs";
import { measureBatch } from "./request-size.mjs";

const fieldNames = Object.keys(fields);

const evidence = {
  place: "地点名・施設名・略称・エリア名。2地点なら両方を含める。「この場所」だけなら省略。",
  date: "対象日や今日・昨日など。前週や普段との比較だけなら比較基準に任せる。",
  time: "時刻、相対的な時刻変更、区間または比較する2時刻の両端。時間の長さやグラフの軸だけなら省略。",
  age: "年代や性別の絞り込み。絞り込みを外す表現も含む。",
  metric: "合計・累計・平均・最大などの集計方法。時間帯の語句や単なる通過数ではない。",
  baseline: "前週、通常との比較、または比較する2時刻全体。連続した区間の集計は含めない。",
  ratio: "仮定して掛ける具体的な割合。数値と単位を含める。増減率を尋ねるだけなら省略。",
  forecast: "予測値か実測値かの指定。両方の言及があれば今回求められた方。",
};
const spanInstructions = field => fields[field] + "の根拠を今回のtextだけから選ぶ。" + evidence[field] +
  "指定がない場合と履歴・画面からの引き継ぎはnone。訂正後の最後の有効な指定、同じ値の再指定、" +
  "明示的な維持・解除には最小の該当語句の候補IDを選ぶ。指定があり語句を特定できない場合だけunavailable。";

const meanings = {
  time: "hourは単一時刻、rangeは連続区間（pendingの補足を含む）、pairは別々の2時刻。",
  metric: "hourは時刻別、sumは合計・累計、meanは平均、peakは最大値。",
  baseline: "weekは前週、usualは普段、pairは2時刻の比較。",
  forecast: "forecastは予測、observedは実測。",
};

function fixedChoice(fixed, name) {
  if (name.startsWith("span_")) return fixed[name] ?? "none";
  if (name.startsWith("meaning_") && fixed["op_" + name.slice(8)] !== "SET") return "unavailable";
  return fixed[name] ?? "unavailable";
}

// The existing test double does not recognize explicit clock preservation.
// Add this case for the new protocol without changing the earlier selector.
function directFixed(input, words, fixed) {
  if (!fixed) return fixed;
  const phrase = /時刻は変えずに|時刻はそのまま|時間帯はそのまま/.exec(input.text);
  if (phrase) {
    const span = words.find(w => w.start === phrase.index && w.text === phrase[0]);
    fixed = { ...fixed, span_time: span?.id ?? "unavailable", op_time: "KEEP" };
  }
  return fixed;
}

export async function extractDirect(input, event, { sentences, words, purpose, decide, fixed }) {
  event.sentenceCount = sentences.length;
  event.requests = [];
  event.required = [];
  event.conflict = false;
  if (!words.length) return { ask: true };
  fixed = directFixed(input, words, fixed);
  const selected = {};
  const shared = Object.fromEntries(words.map(({ id, ...span }) => [id, span]));
  const domain = [...words.map(w => w.id), "none", "unavailable"];

  async function batch(data, qs) {
    measureBatch(event, data, qs);
    const raw = decide ? await decide(data, qs) : Object.fromEntries(qs.map(q =>
      [q.name, { choice: fixedChoice(fixed, q.name), confidence: .99 }]));
    // Never retain an out-of-domain value. Keep valid siblings for diagnostics
    // even though the whole batch is rejected before applying any change.
    const parsed = {};
    for (const q of qs) {
      if (!Object.hasOwn(raw ?? {}, q.name)) continue;
      try { Object.assign(parsed, checked([q], { [q.name]: raw[q.name] })); }
      catch { (event.invalidFields ??= []).push(q.name); }
    }
    Object.assign(event.first, parsed);
    if (event.invalidFields?.length) throw Error("Out of domain");
    if (Object.keys(parsed).length !== qs.length || Object.keys(raw).length !== qs.length)
      throw Error("Incomplete choices");
    Object.assign(selected, answers(parsed));
    const required = qs.filter(({ name }) => !name.startsWith("meaning_") ||
      selected["op_" + name.slice(8)] === "SET");
    event.required.push(...required.map(q => q.name));
    // Confidence is recorded for scoring. Missing required choices still
    // require user clarification.
    event.conflict = required.some(({ name }) => ["unavailable", "UNKNOWN"].includes(selected[name]));
    return !event.conflict;
  }

  if (!await batch({ ...input, candidates: shared }, [
    purpose, ...fieldNames.map(field => question("span_" + field, spanInstructions(field), domain)),
  ])) return { ask: true };

  const specified = fieldNames.filter(field => selected["span_" + field] !== "none");
  const last = [];
  for (const field of specified) {
    last.push(question("op_" + field, fields[field] +
      "について前段で選んだ語句の操作。値の指定・訂正・同じ値の再指定はSET、明示的な維持はKEEP、解除はCLEAR、判断不能はUNKNOWN。",
      ["SET", "KEEP", "CLEAR", "UNKNOWN"]));
    if (meaning[field]) last.push(question("meaning_" + field, fields[field] +
      "について前段で選んだ語句の意味。" + meanings[field] + "指定以外の操作ならunavailable。",
      [...meaning[field], "unavailable"]));
  }

  if (last.length && !await batch({
    ...input,
    previous: { ...selected },
    candidates: Object.fromEntries([...new Set(specified.map(field => selected["span_" + field]))]
      .map(id => [id, shared[id]])),
  }, last)) return { ask: true };

  const picks = specified.map(field => ({
    field, op: selected["op_" + field], meaning: selected["meaning_" + field], span: selected["span_" + field],
  }));
  event.picks = picks;
  return { purpose: selected.purpose, picks };
}
