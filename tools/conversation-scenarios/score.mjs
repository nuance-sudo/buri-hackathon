import { isDeepStrictEqual as equal } from "node:util";
import { dimensions } from "./metrics.mjs";
import { siteNames } from "./generated.mjs";

export const matches = (value, state) => !!value && Object.keys(state).every(k => equal(value[k], state[k])) &&
  !!value.forecast === !!state.forecast && !value.all && value.area == null;

export function mapMatches(map, state) {
  return !!map.forecast === !!state.forecast && map.date === state.date && Number(map.hour) === state.hour &&
    equal(map.pins.map(pin => pin[0]).sort(), [...state.places].sort()) &&
    map.pins.every(([, , label]) => state.age === null ? !/年代|\d代/.test(label) : label.includes(state.age * 10 + "代"));
}

const normalize = text => text.normalize("NFKC").replace(/[\s,]/g, "");

// Match the amount and unit together. For comparisons bind each amount
// to its own label, so swapping the two readings cannot pass.
export function hasReadings(text, readings) {
  const content = normalize(text);
  return readings.every(({ label, value, unit }) => {
    const amount = new RegExp("(?<![0-9.−-])" + value + (unit ?? "件") + "(?!/時)");
    if (readings.length === 1) return amount.test(content);
    return content.split(label).slice(1).some(part => {
      const end = readings.filter(r => r.label !== label).map(r => part.indexOf(r.label)).filter(i => i >= 0);
      return amount.test(part.slice(0, Math.min(32, ...end)));
    });
  });
}

function pinsMatch(map, readings) {
  return readings.every(r => map.pins.some(([id, , label]) =>
    id === r.place && label.replaceAll(",", "").endsWith(" " + r.value)));
}

// The requested number might also appear in a comparison column, a different
// hour or an average. Check what the visible answer actually describes.
function describes(text, state) {
  const line = text.split("\n").find(line => line.includes(state.date));
  if (!line) return false;
  const range = state.metric === "sum" ? state.from + "〜" + state.to + "時台 合計" : state.hour + "時台";
  const parts = line.split("・").map(part => part.trim());
  return parts.includes(range) && line.includes(state.forecast ? "予測" : "実測") &&
    line.includes(state.age == null ? "全年代" : state.age * 10 + "代");
}

// The screen can contain several series. The actor's final answer must be
// unambiguous, including when it repeats a reading in the explanation.
function decisionMatches(text, answer, state, peak) {
  if (!hasReadings(text, answer)) return false;
  const content = normalize(text);
  if (/(件|枚|時台?)(ではな|じゃな|でなく|でない|以外)/.test(content)) return false;
  const labels = [...new Set([...Object.values(siteNames), ...answer.map(r => r.label).filter(Boolean)])];
  const tokens = new RegExp(labels.join("|") + "|([−-]?\\d+(?:\\.\\d+)?)(件|枚)", "g");
  let label;
  for (const [token, value, unit] of content.matchAll(tokens)) {
    if (!unit) { label = token; continue; }
    if (unit !== (answer[0].unit ?? "件")) continue;
    const reading = answer.length === 1 ? answer[0] : answer.find(r => r.label === label);
    if (!reading || (label && reading.label && label !== reading.label) || Number(value) !== reading.value) return false;
  }
  if (!peak) return true;
  const hours = [...content.replace(/\d+時?台?(?:[〜~-]|から)\d+時台?/g, "").matchAll(/(\d+)時(?!間)/g)];
  return hours.length > 0 && hours.every(match => Number(match[1]) === state.hour);
}

export function assess({ state, readings, answer = readings, peak = false }, after, decision, usedUI = false) {
  const pins = pinsMatch(after.map, readings);
  const conditions = pins && mapMatches(after.map, state);
  const card = describes(after.text ?? "", state) && hasReadings(after.text, readings) && hasReadings(after.text, answer);
  const mapOnly = (!after.text || usedUI) && conditions && state.metric === "hour" && answer === readings;
  return {
    state, readings, conditions, display: card || mapOnly, mapOnly: !card && mapOnly,
    decision: decisionMatches(decision, answer, state, peak),
  };
}

export function fixedScore(expected, before, after, events, cancelled) {
  const submit = events.find(e => e.input?.phase === "submit");
  const delegated = events.flatMap(e => e.delegated ?? []);
  const unavailable = after.meta === "集計対象外" ||
    (after.meta === "確認" && /通過数から.+求められません/.test(after.text));
  const initialPurpose = submit?.reply?.purpose;
  const purpose = unavailable ? "unavailable" :
    expected.keepMap && after.meta === "確認" ? "clarify" : initialPurpose ??
    (!submit && after.mode === "component" && after.map.forecast ? "read.value" : undefined);
  const state = expected.state;
  const unchanged = expected.keepMap || expected.cancel || expected.intent === "unavailable";
  return {
    skill: expected.skill ?? expected.intent, readings: expected.readings,
    text: expected.text, expectedIntent: expected.intent, purpose, initialPurpose, state,
    intent: purpose === expected.intent,
    display: (!expected.display || expected.display.test(after.text)) &&
      (!expected.readings?.length || (describes(after.text, state) && hasReadings(after.text, expected.readings))) &&
      (expected.intent !== "unavailable" ||
      !/[0-9０-９,]+\s*(円|万円)/.test(after.text)),
    conditions: mapMatches(after.map, state) && pinsMatch(after.map, expected.readings ?? []) && (!unchanged || equal(before.map, after.map)) &&
      (!expected.cancel || (equal(before.map, cancelled?.map) && cancelled.card !== "clarification")),
    required: !!expected.delegate, calls: delegated.length,
    delegation: expected.delegate ? delegated.length === 1 && matches(delegated[0].candidate, expected.delegate)
      && delegated[0].purpose === expected.intent : !delegated.length,
    unnecessary: expected.intent !== "clarify" && !unavailable && after.meta === "確認",
  };
}

const rate = (rows, test) => ({ count: rows.filter(test).length, total: rows.length });
export function summarize(rows) {
  const valid = rows.filter(r => r.status !== "environment" && r.status !== "budget");
  const fixed = valid.filter(r => r.type === "fixed").flatMap(r => r.scores);
  const free = valid.filter(r => r.type === "free");
  const ops = free.flatMap(r => r.steps.filter(s => s.operation));
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  for (const row of rows) for (const step of row.steps)
    for (const key of Object.keys(usage)) usage[key] += step.command?._usage?.[key] ?? 0;
  return {
    ...dimensions(rows),
    actorUsage: usage,
    environment: rate(rows, r => r.status === "environment"),
    fixed: {
      untested: rate(fixed, s => s.untested),
      intent: rate(fixed, s => s.intent), conditions: rate(fixed, s => s.conditions && s.next !== false),
      uncheckedNext: rate(fixed, s => s.next == null),
      display: rate(fixed, s => s.display), delegation: rate(fixed, s => s.delegation),
      missed: rate(fixed.filter(s => !s.untested && s.required), s => !s.calls),
      extra: rate(fixed.filter(s => !s.untested && !s.required), s => s.calls > 0),
      wrongUpdate: rate(fixed.filter(s => !s.untested), s => !s.conditions || s.next === false),
      unnecessaryClarification: rate(fixed.filter(s => s.expectedIntent !== "clarify"), s => s.unnecessary),
    },
    free: {
      rejected: rate(free.flatMap(r => r.steps), s => s.rejected),
      goal: rate(free, r => r.status === "passed"),
      card: rate(free.filter(r => r.offered), r => r.steps.some(s => s.operation?.card && s.operation.ok)),
      ratioCard: rate(free.filter(r => r.ratioTask), r => r.steps.some(s => s.local && s.operation.ok)),
      viaQuestion: rate(free.filter(r => r.status === "passed"), r =>
        r.steps.some(s => s.command.action === "ask") && !r.steps.some(s => s.operation?.card && s.operation.ok)),
      operation: rate(ops, s => s.operation.ok),
      actions: { count: ops.length, trials: free.length },
      uncheckedCard: free.filter(r => !r.steps.some(s => s.operation?.card && s.operation.ok)).map(r => r.id),
      uncheckedSubmit: free.filter(r => !r.steps.some(s => s.events?.some(e => e.input?.phase === "submit"))).map(r => r.id),
    },
  };
}
