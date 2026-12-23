import kuromoji from "kuromoji";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

const dictPath = join(dirname(createRequire(import.meta.url).resolve("kuromoji/package.json")), "dict");
let tokenizer;
export function dictionary() {
  return tokenizer ??= new Promise((resolve, reject) =>
    kuromoji.builder({ dicPath: dictPath }).build((error, result) => error ? reject(error) : resolve(result)));
}

// Use original UTF-16 offsets, even when the tokenizer counts surrogate pairs as one.
export async function candidates(text) {
  const engine = await dictionary();
  const words = new Map(), sentences = [];
  for (const m of text.matchAll(/[^。！？!?\n]+/gu)) {
    if (!m[0].trim()) continue;
    const sentence = "S" + sentences.length;
    const add = (start, end) => {
      while (start < end && /\s/.test(text[start])) start++;
      while (end > start && /\s/.test(text[end - 1])) end--;
      if (start === end) return;
      const id = "T" + start + "_" + end;
      words.set(id, { id, sentence, start, end, text: text.slice(start, end) });
      return id;
    };
    sentences.push({ id: sentence, span: add(m.index, m.index + m[0].length), text: m[0] });
    for (const part of m[0].matchAll(/[^、，,；;]+/gu)) {
      let cursor = m.index + part.index;
      add(cursor, cursor + part[0].length);
      // Treat a clock range as one clause even when punctuation inside
      // HH:MM or separate numeric tokens exceeds the seven-token window.
      const clock = /(?:朝|夜|午前|午後|夕方)?[0-9０-９]+(?:時台?|[:：]00|(?=[〜~]))/;
      const range = new RegExp(clock.source + "(?:から|〜|~|と)" + clock.source + "(?:まで)?", "g");
      for (const hit of part[0].matchAll(range)) add(cursor + hit.index, cursor + hit.index + hit[0].length);
      const tokens = engine.tokenize(part[0]).map(token => {
        const start = cursor;
        cursor += token.surface_form.length;
        if (text.slice(start, cursor) !== token.surface_form) throw Error("Invalid tokenizer offset");
        return { ...token, start, end: cursor };
      });
      for (const [i, a] of tokens.entries()) {
        if (["助詞", "助動詞", "記号"].includes(a.pos) || a.pos_detail_1 === "接尾") continue;
        for (let j = i; j < Math.min(i + 7, tokens.length); j++) {
          const b = tokens[j], next = tokens[j + 1];
          if (b.pos === "助詞" && tokens[j - 1]?.pos !== "助動詞" &&
              !/^(から|まで|で)$/.test(b.surface_form)) continue;
          if (b.pos_detail_1 === "数" && next && (next.pos_detail_1 === "数" ||
            /^(時|日|月|代|%|％|パーセント|歳|年)$/.test(next.surface_form))) continue;
          add(a.start, b.end);
        }
      }
    }
  }
  return { sentences, words: [...words.values()] };
}

const fields = { place: "地点またはエリア", date: "日付", time: "時刻・時間帯", age: "年代・性別",
  metric: "集計方法", baseline: "比較基準", ratio: "試算する割合", forecast: "予測・実測" };
const meaning = { time: ["hour", "range", "pair"], metric: ["hour", "sum", "mean", "peak"],
  baseline: ["week", "usual", "pair"], forecast: ["forecast", "observed"] };
const question = (name, instructions, values) => ({ type: "choice", name, instructions,
  choices: values.map(value => ({ value, description: value })) });
const answers = raw => Object.fromEntries(Object.entries(raw).map(([key, v]) => [key, v.choice]));

export function checked(questions, raw, review = false) {
  if (!raw || Object.keys(raw).length !== questions.length) throw Error("Incomplete choices");
  return Object.fromEntries(questions.map(q => {
    const value = raw[q.name];
    const choice = review ? value : value?.choice, confidence = value?.confidence ?? null;
    if (!q.choices.some(c => c.value === choice) ||
        !(confidence === null || (Number.isFinite(confidence) && confidence >= 0 && confidence <= 1)))
      throw Error("Out of domain");
    return [q.name, { choice, confidence }];
  }));
}

// A deterministic test double. No label, map proposal or previous extraction is an input.
function mock(text, words, pending) {
  const regex = {
    place: /南口の?ロータリー|富山駅|マルート前?|総曲輪(?:フェリオ)?|北口(?:中央)?|中央通り|市民プラザ|マリエ(?:富山)?|CIC(?:ビル前?)?|シック|北陸銀行|親水広場|南北自由通路|駅構内/gi,
    date: /[\d一二三四五六七八九十]+月[\d一二三四五六七八九十]+日|今日|今朝|本日|最新|昨日/g,
    time: /(?:朝|夜|午前|午後|夕方)?[\d一二三四五六七八九十]+(?:時(?!間)台?|:00|(?=[〜~]))(?:まで|から)?|\d時間遅らせて|時間指定だけ外して|1日の合計|正午/g,
    age: /年齢関係なく|全年代|性別の絞り込みはもう外して|男女合わせた|女性だけという指定をリセット|\d+代|男性|女性/g,
    forecast: /予測|予想|実測|実績/g, metric: /合計|累計|トータル|平均|ピーク|最大/g,
    baseline: /前週|先週|一週間前|前の週|普段|いつもの|過去4週/g, ratio: /\d+(?:\.\d+)?(?:%|％|パーセント)/g,
  };
  const out = {};
  for (const [field, re] of Object.entries(regex)) {
    let hits = [...text.matchAll(re)];
    if (!hits.length) continue;
    if (field === "metric" && /合計から.+切り替え/.test(text)) continue;
    if (/やっぱり|訂正|じゃなく/.test(text) && hits.length > 1 && ["time","metric","age","place"].includes(field))
      hits = hits.slice(-1);
    const h = hits.at(-1);
    const start = ["place", "time"].includes(field) ? hits[0].index : h.index;
    const end = h.index + h[0].length;
    const span = words.filter(w => w.start <= start && w.end >= end).sort((a,b) => a.text.length - b.text.length)[0];
    const clear = /外し|関係なく|全年代|合わせた|リセット/.test(h[0]);
    out["mentioned_" + field] = "yes";
    out["sentence_" + field] = span?.sentence ?? "unavailable";
    out["op_" + field] = clear ? "CLEAR" : "SET";
    out["span_" + field] = span?.id ?? "unavailable";
    out["meaning_" + field] = field === "time" ? hits.length > 1 ? /から|〜|~/.test(text) ? "range" : "pair" :
      pending || /1日の/.test(text) ? "range" : "hour" : field === "metric" ? /平均/.test(h[0]) ? "mean" :
      /ピーク|最大/.test(h[0]) ? "peak" : "sum" : field === "forecast" ? /予/.test(h[0]) ? "forecast" : "observed" :
      /普段|いつも|過去/.test(h[0]) ? "usual" : "week";
  }
  if (out.meaning_time === "pair") {
    for (const key of ["mentioned", "op", "sentence", "span"]) out[key + "_baseline"] = out[key + "_time"];
    out.meaning_baseline = "pair";
  }
  out.purpose = /理由|背景|なぜ|どうして|要因/.test(text) ? "explain.result" :
    /増加率|何[%％]|増減率/.test(text) ? "compare.rate" : out.mentioned_ratio ? "derive.proportion" :
    /出店|ピーク|最多|最大|順位/.test(text) ? "rank.order" :
    /比較|比べ|差|多かった|プラス|違う(?!かも)|違い/.test(text) ? "compare.difference" :
    /グラフ|推移/.test(text) ? "read.series" : /違うかも|別のやつ/.test(text) ? "clarify" : "read.value";
  return out;
}

export async function extract(input, event, { purpose, decide, review, threshold, decisionsOnly = false }) {
  const { text } = input;
  const { sentences, words } = await candidates(text);
  event.candidates = words.map(w => w.id);
  event.first = {};
  if (!words.length) return { ask: true };
  const fixed = !decide && mock(text, words, input.pending);
  const selected = {};
  event.required = [];
  let reviewed = false;
  const shared = Object.fromEntries(words.map(w => [w.id, w.text]));
  async function batch(qs, extra = {}) {
    if (!qs.length) return true;
    const data = { ...input, ...extra, previous: { ...selected } };
    const raw = decide ? await decide(data, qs) : Object.fromEntries(qs.map(q =>
      [q.name, { choice: fixed[q.name] ?? "no", confidence: .99 }]));
    const parsed = checked(qs, raw);
    Object.assign(event.first, parsed);
    Object.assign(selected, answers(parsed));
    // Resolve upstream uncertainty before constructing dependent domains.
    // The review allowance is shared across all three batches.
    const required = key => !key.startsWith("meaning_") || selected["op_" + key.slice(8)] === "SET";
    const contradictory = key => required(key) && ["unavailable", "UNKNOWN"].includes(selected[key]);
    const uncertain = qs.filter(({name}) => required(name) &&
      (parsed[name].confidence == null || parsed[name].confidence <= threshold || contradictory(name)));
    event.conflict ||= qs.some(({name}) => contradictory(name));
    event.required.push(...qs.map(q => q.name).filter(required));
    // Decisions-only calibration observes confidence without gating on it.
    // Required unavailable/UNKNOWN choices still fail closed.
    if (decisionsOnly) return !qs.some(({name}) => contradictory(name));
    if (!uncertain.length) return true;
    if (!review || reviewed) return false;
    reviewed = true;
    const patch = await review(data, uncertain);
    event.reviewed = answers(checked(uncertain, patch, true));
    Object.assign(selected, event.reviewed);
    return !qs.some(({name}) => contradictory(name));
  }
  const fieldsList = Object.keys(fields);
  if (!await batch([purpose, ...fieldsList.map(f => question("mentioned_" + f,
    fields[f] + "を今回指定・訂正・解除・明示維持しているか。省略はno。", ["yes","no"]))])) return { ask: true };
  const mentioned = fieldsList.filter(f => selected["mentioned_" + f] === "yes");
  if (sentences.length > 1 && !await batch(mentioned.map(f => question("sentence_" + f,
    fields[f] + "の有効な指定文。撤回は除く。", [...sentences.map(s => s.id), "unavailable"])),
    { sentences: Object.fromEntries(sentences.map(s => [s.id, s.text])) })) return { ask: true };
  const last = [];
  for (const f of mentioned) {
    const sentence = selected["sentence_" + f] ?? sentences[0].id;
    const ids = words.filter(w => w.sentence === sentence).map(w => w.id);
    if (!ids.length) return { ask: true };
    last.push(question("op_" + f, fields[f] + "の操作。維持KEEP、指定SET、解除CLEAR、不明UNKNOWN。", ["SET","KEEP","CLEAR","UNKNOWN"]),
      question("span_" + f, fields[f] + "の根拠となる最小の原文。2地点や時間の両端はまとめて選択。candidatesのIDを返す。", [...ids,"unavailable"]));
    if (meaning[f]) last.push(question("meaning_" + f, fields[f] +
      "の意味。hourは単一時刻、rangeは区間（pendingの開始・終了を補う場合も含む）、pairは2時刻、weekは前週、usualは普段。SET以外はunavailable。",
      [...meaning[f],"unavailable"]));
  }
  if (!await batch(last, { candidates: shared })) return { ask: true };
  const picks = mentioned.map(field => ({ field, op: selected["op_" + field], meaning: selected["meaning_" + field],
    span: selected["span_" + field] }));
  event.picks = picks;
  return { purpose: selected.purpose, picks };
}
