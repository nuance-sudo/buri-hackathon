// Independent labels. Do not import application code or infer expectations from a prediction.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
export const version = "kanburi-dialogue-ja-1";
const source = readFileSync(new URL("cases.txt", import.meta.url), "utf8");
export const hash = createHash("sha256").update(source).digest("hex");
const pad = n => String(n).padStart(2, "0");
export const date = n => {
  assert.ok(Number.isInteger(+n) && n >= 1 && n <= 24, String(n));
  return "2026-12-" + pad(n);
};
export const ids = Array.from({ length: 27 }, (_, i) => pad(i + 1));
export const dates = Array.from({ length: 24 }, (_, i) => date(i + 1));
export const hours = Array.from({ length: 19 }, (_, i) => i + 5);
export const ages = [null, 2, 3, 4, 8, 9];
export const initial = { sites: ["17", "20"], date: date(24), age: null, forecast: false, window: [11], metric: "hour" };

// The 18/19 December totals match the example. Hourly profiles are synthetic.
export function count(site, day, h, age, forecast = false) {
  const d = +day.slice(-2);
  const id = +site;
  if (forecast) return d === 24 && age == null ? 150 + 3 * id + 2 * h : null;
  let n = 100 + 3 * id + 4 * d + (7 * h + id * d + d * h) % 59;
  if (site === "08" && (d === 18 || d === 19))
    n = d === 18 ? (h === 8 ? 335 : 120) : (h === 8 ? 162 : 70);
  if (age == null) return n;
  const women = Math.floor(n * 0.47);
  if (age === 9) return women;
  if (age === 8) return n - women;
  return [2, 3, 4].includes(age) ? Math.floor(n * (age + 1) / 20) : null;
}
function state(code) {
  const [places, day, span, attr, extra] = code.split("/");
  const sites = places.split(",");
  assert.ok(!extra && sites.length <= 2 && new Set(sites).size === sites.length && sites.every(s => ids.includes(s)), code);
  const window = span === "-" ? [5, 23] : span.split("-").map(Number);
  assert.ok(window.every(h => hours.includes(h)) && (window.length === 1 || (window.length === 2 && window[0] < window[1])), code);
  const forecast = attr === "F";
  const age = !attr || forecast ? null : Number(attr);
  assert.ok(ages.includes(age) && (!forecast || day === "24"), code);
  return { sites, date: date(day), age, forecast, window, metric: window.length === 1 ? "hour" : "sum" };
}
export function expected(label, before, manual) {
  if (label.startsWith("?")) {
    const reason = label.slice(1);
    assert.ok(["endHour", "attribute", "date", "intent", "time", "baseline"].includes(reason));
    return { state: before, action: "clarify", reason };
  }
  const [code, op = ""] = label.split(":");
  const s = state(code);
  const [start, end = start] = s.window;
  const sum = (site, day) => hours.filter(h => start <= h && h <= end)
    .reduce((total, h) => total + count(site, day, h, s.age, s.forecast), 0);
  const values = s.sites.map(site => sum(site, s.date));
  if (manual) return { state: s, action: "map" };
  if (s.sites.length === 2) {
    assert.equal(op, "");
    return { state: s, action: "places", value: Math.abs(values[0] - values[1]) };
  }
  const site = s.sites[0];
  if (/^[DE]\d+$/.test(op)) {
    const prior = date(op.slice(1));
    assert.ok(prior < s.date && !s.forecast);
    const left = sum(site, prior);
    const delta = values[0] - left;
    const result = { state: s, action: op[0] === "E" ? "explain" : "dates", prior,
      values: [left, values[0]], value: delta, percent: left ? Math.round(delta / left * 1000) / 10 : null };
    if (op[0] === "E") result.qualified = true;
    return result;
  }
  if (/^HD\d+$/.test(op)) {
    const first = +op.slice(2);
    assert.ok(hours.includes(first) && first < start && s.metric === "hour");
    return { state: { ...s, window: [first, start], metric: "pair" }, action: "hours",
      value: values[0] - count(site, s.date, first, s.age) };
  }
  assert.ok(["C", "T", ""].includes(op));
  return { state: s, action: op === "C" ? "chart" : op === "T" ? "table" : "read", value: values[0] };
}
export function dialogues() {
  const result = [], groups = new Set();
  let category, title, index;
  for (const line of source.trim().split(/\r?\n/)) {
    if (line.startsWith("# ")) {
      [, category, title] = line.split(" ");
      assert.ok(title && !groups.has(category));
      groups.add(category);
      index = 0;
      continue;
    }
    const id = category + "-" + pad(++index);
    assert.ok(category && index <= 10);
    let before = initial;
    const turns = line.split("|").map((part, i) => {
      const p = part.indexOf(" ");
      assert.ok(p > 0, id);
      const text = part.slice(p + 1).trim();
      const control = /^!(site|day|hour|forecast)=(\d+|on)$/.exec(text);
      assert.ok(text && (!text.startsWith("!") || control), id);
      const input = control ? { type: control[1], value: control[2] } : { type: "say", text };
      const gold = expected(part.slice(0, p), before, control);
      if (control) {
        const patch = { site: () => ({ sites: [input.value] }), hour: () => ({ metric: "hour", window: [+input.value] }),
          day: () => ({ date: date(input.value) }), forecast: () => ({ forecast: true, age: null }) };
        assert.deepEqual(gold.state, { ...before, ...patch[input.type]() }, id);
      }
      before = gold.state;
      return { id: id + "-" + pad(i + 1), input, expected: gold };
    });
    assert.ok(turns.length >= 5 && turns.length <= 10 && turns.filter(t => t.input.type === "say").length >= 5, id);
    result.push({ id, category, title, split: index <= 2 ? "dev" : "holdout", initial, turns });
  }
  assert.equal(groups.size, 10);
  assert.equal(result.length, 100);
  assert.equal(new Set(result.map(d => JSON.stringify(d.turns.map(t => t.input)))).size, 100);
  return result;
}
