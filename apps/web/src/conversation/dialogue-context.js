// Derive context from committed selections. Never mutate chat history or keep
// a second copy of map filters. Indexes refer to the same window as dispatch.
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { observationWindow } from "./selection-state.js";

function reading(p) {
  return p && !p.areaIds && !p.forecast && !p.slots && !p.baseline && !p.blocked &&
    ["find", "when", "filter", "chart", "compare"].includes(p.view) &&
    ["hour", "sum", "mean"].includes(p.metric);
}

function axis(a, b) {
  if (a.age !== b.age || a.metric !== b.metric ||
      (a.metric !== "hour" && (a.from !== b.from || a.to !== b.to))) return;
  const changed = [];
  if (a.places[0].locationId !== b.places[0].locationId) changed.push("place");
  if (a.date !== b.date) changed.push("date");
  if (a.metric === "hour" && a.hour !== b.hour) changed.push("time");
  return changed.length === 1 ? changed[0] : undefined;
}

function observations(log, base, manual) {
  const rows = [];
  const offset = Math.max(0, log.length - 8);
  for (const [i, e] of log.entries()) {
    const p = e.result;
    if (e.issue || e.comparison || e.mode === "agent" || !reading(p) ||
        p.version !== base.version || p.places.length !== 1 || (e.manual && !manual)) {
      rows.length = 0;
      continue;
    }
    // A replacement retracts the previous reading from implicit references.
    if (/じゃなく|ではなく|やっぱり|訂正/.test(e.query ?? "")) rows.pop();
    const prior = rows.at(-1)?.p;
    if (prior && prior.places[0] === p.places[0] && prior.date === p.date && prior.age === p.age &&
        prior.metric === p.metric && prior.hour === p.hour && prior.from === p.from && prior.to === p.to) rows.pop();
    rows.push({ p, index: i - offset });
  }
  return rows;
}

// Parse the operand separately from the requested comparison.
const comparison = /^(.*?)(?:比較|ひかく|比べ|くらべ|差|違い)(?:して|する|て|は|を見せて|を教えて|を出して|てみて|してください)?$/;
const implicit = /^(?:この|その|さっきの|今の)?(?:2つ|二つ|両方|2地点|二地点|2か所|2箇所)?(?:の|を)?$/;
const endpoints = /^(?:最初|はじめ)と(?:最後|今|現在)(?:の地点|の場所)?(?:を|で)?$/;
const previous = /^(?:さっき|前|先ほど|以前)(?:に)?(?:見た|調べた|出した)?(?:の|の?場所|の?地点)と(?:今の(?:場所|地点)?を?)?$/;
const selected = /^(?:さっき|前)の(?:場所|地点)と今選んだ(?:場所|地点)を?$/;
const reset = /^(時間帯?|時刻|年代|年齢|属性|性別)(?:の?指定)?(?:だけ|のみ|も)?(?:を)?(?:外して|解除して?|リセット|クリア|解除)$/;

export async function resolveContext({ q, base, log, data, signal, dateRequest, readRequest }) {
  const last = log.at(-1);
  if (!last || last.result !== base || (data.version != null && base.version !== data.version) || last.resume && last.clarify) return;
  const text = q.replace(/[?。!]+$/, "");
  const ask = notice => ({ task: base, issue: "notice", mode: "agent", q, grounded: true,
    pendingComparison: !notice, notice: notice ?? "どの日付・時刻・地点と比べますか？" });
  const show = task => ({ task: { ...task, answer: null, goal: null }, mode: "component", q, grounded: true });
  const dates = last.comparison?.kind === "dates" && !last.issue && last.comparison.dates;
  const relative = /^(?:さらに|その|もう1日)?(前日|翌日|昨日|きのう|一昨日|今日|本日)(?:は|なら|も|の分は|にして)?$/.exec(text);
  if (dates) {
    if (relative) return ask("比較する2つの日付を指定してください。");
    const both = /^(?:両日|その2日|この2日)(?:とも|の)?(\d{1,2})時台?(?:なら|は|で|にして)?$/.exec(text);
    if (both) {
      const hour = +both[1];
      if (hour > 23 || dates.some(d => hour < firstObservationHour(d))) return ask("両日に共通する時刻を指定してください。");
      return { ...dateRequest(q, { ...base, hour, metric: "hour" }, dates), grounded: true };
    }
  }
  if (base.slots && base.places.length === 1 && /^\d{1,2}時台?だけ(?:にして)?$/.test(text)) {
    const hour = parseInt(text, 10);
    if (base.slots.includes(hour)) return show({ ...base, view: "when", slots: undefined, baseline: null, hour });
  }
  if (!reading(base) || last.comparison) return;
  const pair = base.view === "compare" && base.places.length === 2;
  if (relative && (pair || base.places.length === 1)) {
    const word = relative[1];
    const day = word === "前日" || word === "翌日" ? shiftDate(base.date, word === "前日" ? -1 : 1)
      : shiftDate(data.calendar.today, word === "一昨日" ? -2 : /昨日|きのう/.test(word) ? -1 : 0);
    if (!data.calendar.observed.has(day)) return ask(day + " の実測は収録されていません。別の日付を指定してください。");
    await data.ensure(day, signal);
    signal.throwIfAborted();
    const window = observationWindow(base, day);
    if (base.metric === "hour" ? window.hour !== base.hour :
      base.from !== firstObservationHour(base.date) && base.from !== window.from)
      return ask("その日付では同じ時間帯を指定できません。");
    if (base.age != null && !data.days.get(day)?.hasAttributes) return ask("指定した日付には属性別の集計がありません。");
    return show({ ...base, ...window, date: day });
  }
  if (pair) {
    const field = reset.exec(text)?.[1];
    if (field) return show(/時間|時刻/.test(field)
      ? { ...base, metric: "sum", from: firstObservationHour(base.date), to: 23 }
      : { ...base, age: null });
    // Reuse the normal parser and its validation for dates, time ranges and
    // attributes. Retain the task only when both original operands survive.
    const req = await readRequest(q, base, signal);
    const plan = req.task;
    if (!req.issue && !req.comparison && req.mode === "component" && reading(plan) &&
        ["when", "filter"].includes(plan.view) && plan.places.length === 2 &&
        plan.places.every((p, i) => p === base.places[i])) {
      return { ...req, task: { ...plan, view: "compare" } };
    }
    return req;
  }
  const resume = last.issue && last.request?.pendingComparison;
  const operand = comparison.exec(text)?.[1] ?? (resume ? text : undefined);
  if (operand == null || base.places.length !== 1 || (last.issue && !resume)) return;
  const first = endpoints.test(operand);
  const recent = /^直近の(?:2|二)(?:地点|つ|か所)を?$/.test(operand);
  const manual = selected.test(operand);
  const indirect = previous.test(operand);
  if (!(first || recent || manual || indirect || (!resume && implicit.test(operand)))) return;
  // A bare comparison after a map edit uses the existing same-scope history search.
  if (last.manual && !operand && !resume) return;
  if (manual && !last.manual) return ask();
  const rows = observations(resume ? log.slice(0, -1) : log, base, manual);
  if (rows.length < 2) return last.manual || first || recent || manual || indirect ? ask() : undefined;
  const make = ({ p, index }) => {
    const kind = axis(p, base);
    if (!kind) return;
    if (kind === "place") return { index, kind, request: show({ ...base, view: "compare",
      area: null, all: false, places: [p.places[0], base.places[0]] }) };
    if (first || recent || manual || /地点|箇所|か所|場所/.test(text)) return;
    if (kind === "date") return { index, kind, request: { ...dateRequest(q, base, [p.date, base.date].sort()), grounded: true } };
    const slots = [p.hour, base.hour].sort((a, b) => a - b);
    return { index, kind, slots };
  };
  if (indirect) {
    const unique = new Map();
    for (const row of rows.slice(0, -1)) {
      if (row.index < 0) continue;
      const c = make(row);
      if (c?.kind === "place") unique.set(row.p.places[0].locationId, c);
      else if (c) return ask();
    }
    const options = [...unique.values()];
    if (options.length > 1) return resume ? ask() : { ...ask(), options };
    return options[0]?.request ?? ask();
  }
  const candidate = make(first ? rows[0] : rows.at(-2));
  if (!candidate || (!first && !recent && !manual && candidate.kind === "place" &&
      new Set(rows.map(r => r.p.places[0].locationId)).size > 2)) return ask();
  if (candidate.slots) {
    const [a, b] = candidate.slots;
    const req = await readRequest(a + "時と" + b + "時を比較", base, signal);
    return req.operation === "hours" ? { ...req, q } : ask();
  }
  return candidate.request;
}
