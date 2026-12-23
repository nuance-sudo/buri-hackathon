import kuromoji from "kuromoji";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";

// CJS Web Functions load the bundled dictionary beside index.js. Local ESM
// evaluation and tests use the dependency's installed dictionary.
const dictPath = import.meta.url
  ? join(dirname(createRequire(import.meta.url).resolve("kuromoji/package.json")), "dict")
  : join(__dirname, "dict");
let tokenizer;
export function dictionary() {
  return tokenizer ??= new Promise((resolve, reject) =>
    kuromoji.builder({ dicPath: dictPath }).build((error, result) => error ? reject(error) : resolve(result)))
    .catch(error => { tokenizer = undefined; throw error; });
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
