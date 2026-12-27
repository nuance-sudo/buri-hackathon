import { expect, it } from "vitest";
import { normalizeSpeech } from "../apps/web/src/conversation/voice-normalize.js";

it.each([
  ["昨日の浸水広場", "昨日の親水広場"],
  ["まるーっと前と地下道南戸地", "マルート前と地下道南口"],
  ["そうがわベース", "SOGAWA BASE"],
  ["総川フェリオ", "総曲輪フェリオ"],
  ["ＱＰＯボックス", "旧P.O.BOX"],
  ["まるっと一日で", "まるっと一日で"],
  ["先日の夕方", "先日の夕方"],
  ["Uターンと夕刊", "Uターンと夕刊"],
])("音声の地点補正 %s", (input, expected) => {
  expect(normalizeSpeech(input)).toBe(expected);
  expect(normalizeSpeech(expected)).toBe(expected);
});
