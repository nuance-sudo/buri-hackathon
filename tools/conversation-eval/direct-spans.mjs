// Evaluation adapter for the shared two-stage selector.
import { extractDirect as choose } from "../../src/conversation/direct/direct-spans.mjs";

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
  fixed = directFixed(input, words, fixed);
  return choose(input, event, { sentences, words, purpose,
    decide: decide ?? ((_data, qs) => Object.fromEntries(qs.map(q =>
      [q.name, { choice: fixedChoice(fixed, q.name), confidence: .99 }]))),
  });
}
