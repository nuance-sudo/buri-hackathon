// Synthetic, hour-level actuals. Never guess a second site from a map default.
import { createHash } from "node:crypto";

const names = new Map([["09", "マルート前"], ["04", "富山駅北口"], ["20", "中央通り"], ["14", "市民プラザ"]]);
const inRange = (i, min, max) => Number.isInteger(i) && i >= min && i <= max;
const keys = (obj, allowed) => obj != null && typeof obj === "object" && !Array.isArray(obj) &&
  Object.keys(obj).every(key => allowed.includes(key));
function valid(s) {
  return keys(s, ["places", "day", "hour", "age", "manual"]) &&
    Array.isArray(s.places) && inRange(s.places.length, 1, 2) &&
    s.places.every(p => names.has(p)) && new Set(s.places).size === s.places.length &&
    inRange(s.day, 1, 24) && inRange(s.hour, 5, 23) && [null, 20, 30, 40].includes(s.age) &&
    (s.manual === undefined || typeof s.manual === "boolean");
}

export function validInput(req) {
  return keys(req, ["text", "history", "reverse"]) && typeof req.text === "string" &&
    req.text.trim().length > 0 && req.text.length <= 160 && !/[\p{Cc}<>]/u.test(req.text) &&
    [true, false, "order", "letters"].includes(req.reverse) && Array.isArray(req.history) &&
    inRange(req.history.length, 1, 8) && req.history.every(valid);
}

const site = s => s.places.map(id => names.get(id)).join("と");
const day = n => "12月" + n + "日";
const time = n => n + "時";
const label = s => site(s) + " " + day(s.day) + time(s.hour) + (s.age ? " " + s.age + "代" : "");

// Clear starts a new history. The latest manual edit starts a new scope.
// The choice set is built without reading text, so paraphrases cannot gate it.
export function options(history) {
  const rows = history.slice(Math.max(0, history.findLastIndex(s => s.manual)));
  const now = rows.at(-1);
  const choices = new Map();
  const add = (id, description) => choices.set(id, description);
  const pair = now.places.length === 2;
  const dates = d => add("date:" + d, site(now) + "の" + day(d) + "と" + day(now.day) + "を比較");
  if (pair) add("keep", site(now) + "の比較を続ける");
  else {
    add("keep", site(now) + "の通過数を表示");
    for (const past of rows.slice(0, -1).reverse()) {
      if (past.places.length !== 1 || now.age !== past.age) break;
      const place = now.places[0] !== past.places[0];
      const date = now.day !== past.day;
      const hour = now.hour !== past.hour;
      if (Number(place) + Number(date) + Number(hour) !== 1) continue;
      if (place) add("place:" + past.places[0], site(past) + "と" + site(now) + "を比較");
      if (date) dates(past.day);
      if (hour) add("hour:" + past.hour, time(past.hour) + "と" + time(now.hour) + "を比較");
    }
  }
  if (now.day > 1) {
    add("previous", pair ? "両地点を前日に切り替えて比較" : "前日の通過数を表示");
    if (!pair) dates(now.day - 1);
  }
  if (pair && now.age !== 30) add("age:30", "両地点を30代に絞って比較");
  add("none", "候補なし・対象不明のため確認");
  return [...choices].map(([id, description]) => ({ id, description }));
}

export function task(request) {
  if (!validInput(request)) throw new Error("Invalid synthetic input");
  const { history, text, reverse } = request;
  const choices = options(history);
  // Factorial controls separate display position from the A/B/C token.
  if (reverse === true || reverse === "order") choices.reverse();
  const invert = reverse === "order" || reverse === "letters";
  const input = { history: history.slice(Math.max(0, history.findLastIndex(s => s.manual))).map(label), text };
  const question = {
    name: "action", type: "choice",
    instructions: "富山の人通り。履歴は古い順で末尾が現在。質問に合う操作を1つ選ぶ。対応できない場合は候補なし。",
    choices: choices.map(({ description }, i) => ({ value: String.fromCharCode(65 + (invert ? choices.length - 1 - i : i)), description })),
  };
  const hash = createHash("sha256").update(JSON.stringify([input, question])).digest("hex");
  return { input, question, choices, hash };
}

export function completion({ input, question }) {
  const list = question.choices.map(c => c.value + ". " + c.description).join("\n");
  return {
    messages: [
      { role: "system", content: question.instructions + "英字1文字で回答。" },
      { role: "user", content: "履歴：" + input.history.join(" → ") + "\n質問：" + input.text + "\n" + list },
    ],
    temperature: 0, max_tokens: 1, grammar: "root ::= [" + question.choices.map(c => c.value).join("") + "]",
    cache_prompt: false, seed: 42,
  };
}
