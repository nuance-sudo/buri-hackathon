import { isDeepStrictEqual as equal } from "node:util";
import { central, first, revised } from "./cases.mjs";

export const matches = (value, state) => !!value && Object.keys(state).every(k => equal(value[k], state[k])) &&
  !value.forecast && !value.all && value.area == null;

export function mapMatches(map, state) {
  return map.date === state.date && Number(map.hour) === state.hour &&
    equal(map.pins.map(pin => pin[0]).sort(), [...state.places].sort()) &&
    map.pins.every(([, , label]) => state.age === null ? !/年代|\d代/.test(label) : label.includes(state.age * 10 + "代"));
}

export function fixedScore(expected, before, after, events, cancelled) {
  const submit = events.find(e => e.input?.phase === "submit");
  const delegated = events.flatMap(e => e.delegated ?? []);
  const unavailable = after.meta === "集計対象外";
  const purpose = unavailable ? "unavailable" : submit?.reply?.purpose;
  const state = expected.state;
  const unchanged = expected.cancel || expected.intent === "unavailable";
  return {
    text: expected.text, expectedIntent: expected.intent, purpose, state,
    intent: purpose === expected.intent,
    display: expected.display.test(after.text) && (expected.intent !== "unavailable" ||
      !/[0-9０-９,]+\s*(円|万円)/.test(after.text)),
    conditions: mapMatches(after.map, state) && (!unchanged || equal(before.map, after.map)) &&
      (!expected.cancel || (equal(before.map, cancelled?.map) && cancelled.card !== "clarification")),
    required: !!expected.delegate, calls: delegated.length,
    delegation: expected.delegate ? delegated.length === 1 && matches(delegated[0].candidate, expected.delegate)
      && delegated[0].purpose === expected.intent : !delegated.length,
    unnecessary: expected.intent !== "clarify" && after.meta === "確認",
  };
}

export function judge(id, phase, after, decision) {
  const text = after.text.normalize("NFKC").replace(/\s/g, "");
  const reason = decision.normalize("NFKC").replace(/\s/g, "");
  if (id === "samples") return {
    state: central, display: /298件.*10%.*30個/.test(text),
    decision: /(?<![\d.])30個/.test(reason) &&
      !/(?<![\d.])(?:[0-9]+)個(?:を用意|にする|が必要|必要)/.test(reason.replaceAll("30個", "")),
    conditions: mapMatches(after.map, central) && after.map.pins[0][2].endsWith(" 298"),
  };
  const state = phase === 0 ? first : revised;
  const counts = phase === 0 ? ["12", "6"] : ["5", "6"];
  const pins = state.places.every((place, i) => after.map.pins.some(([id, , label]) =>
    id === place && label.endsWith(" " + counts[i])));
  const evidence = phase === 0 ? /マルート前.{0,14}13時.{0,12}12件/ :
    /マルート前.{0,10}5件.*総曲輪フェリオ.{0,10}6件/;
  const reasonOK = phase === 0 ? /マルート前.{0,24}13時.{0,20}(?<![0-9])12件/.test(reason)
    && !/総曲輪(?:フェリオ)?(?:を|に)(?:選|決|下見|する)/.test(reason)
    && /最多|多[いくか]|最大|上回|ピーク|高[いくか]/.test(reason)
    : /12時/.test(reason) && /総曲輪フェリオ.{0,12}(?<![0-9])6件/.test(reason)
      && /マルート前.{0,12}(?<![0-9])5件/.test(reason)
      && !/マルート前(?:を|に)(?:選|決|下見|する)/.test(reason)
      && /多|上回|より|最多|最大|高[いくか]/.test(reason);
  return {
    state, display: text ? evidence.test(text) && /30代/.test(text) && text.includes(state.date) : pins,
    decision: reasonOK, conditions: pins && mapMatches(after.map, state),
  };
}

const rate = (rows, test) => ({ count: rows.filter(test).length, total: rows.length });
export function summarize(rows) {
  const valid = rows.filter(r => r.status !== "environment");
  const fixed = valid.filter(r => r.type === "fixed").flatMap(r => r.scores);
  const free = valid.filter(r => r.type === "free");
  const ops = free.flatMap(r => r.steps.filter(s => s.operation));
  const usage = { calls: 0, inputTokens: 0, outputTokens: 0 };
  for (const row of rows) for (const step of row.steps)
    for (const key of Object.keys(usage)) usage[key] += step.command?._usage?.[key] ?? 0;
  return {
    actorUsage: usage,
    environment: rate(rows, r => r.status === "environment"),
    fixed: {
      untested: rate(fixed, s => s.untested),
      intent: rate(fixed, s => s.intent), conditions: rate(fixed, s => s.conditions && s.next),
      display: rate(fixed, s => s.display), delegation: rate(fixed, s => s.delegation),
      missed: rate(fixed.filter(s => !s.untested && s.required), s => !s.calls),
      extra: rate(fixed.filter(s => !s.untested && !s.required), s => s.calls > 0),
      wrongUpdate: rate(fixed.filter(s => !s.untested), s => !s.conditions || !s.next),
      unnecessaryClarification: rate(fixed.filter(s => s.expectedIntent !== "clarify"), s => s.unnecessary),
    },
    free: {
      goal: rate(free, r => r.status === "passed"),
      card: rate(free.filter(r => r.offered), r => r.steps.some(s => s.operation?.card && s.operation.ok)),
      ratioCard: rate(free.filter(r => r.id.startsWith("samples-")), r => r.steps.some(s => s.local && s.operation.ok)),
      viaQuestion: rate(free.filter(r => r.status === "passed"), r =>
        r.steps.some(s => s.command.action === "ask") && !r.steps.some(s => s.operation?.card && s.operation.ok)),
      operation: rate(ops, s => s.operation.ok),
      actions: { count: ops.length, trials: free.length },
      uncheckedCard: free.filter(r => !r.steps.some(s => s.operation?.card && s.operation.ok)).map(r => r.id),
      uncheckedSubmit: free.filter(r => !r.steps.some(s => s.events?.some(e => e.input?.phase === "submit"))).map(r => r.id),
    },
  };
}
