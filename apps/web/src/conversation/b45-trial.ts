import { b3Sites } from "../../../../src/conversation/b3.js";
import { b45Choices, b45Request, type B45Request } from "../../../../src/conversation/b45.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import { ageLabels } from "../../../../src/passages/attributes.js";
import type { PreviewAuthValue } from "../api/client.js";
import { requireReply, teamOrigin } from "./decision.js";
import type { Comparison } from "./period-answer.js";
import { observationWindow, selectHour, type SharedSelection } from "./selection-state.js";
import { reading, type DemoData } from "./snapshot.js";

type Entry = { result: SharedSelection; manual?: boolean; issue?: string; mode?: string;
  comparison?: Comparison; query?: string; request?: { b45?: { id: string }; b45ReadOnly?: boolean } };
type Row = B45Request["history"][number];

function state(p: SharedSelection, places: string[]): Row {
  return { places, date: p.date, hour: p.hour, age: p.age, ...(p.forecast && { forecast: true }) };
}

function sameState(a: Row | undefined, b: Row) {
  return a && a.date === b.date && a.hour === b.hour && a.age === b.age && !!a.forecast === !!b.forecast &&
    a.places.join() === b.places.join();
}

function observation({ result: p, comparison, mode }: Entry): Row | undefined {
  if (mode === "agent" || p.all || p.area || p.areaIds || p.slots || p.baseline || p.metric !== "hour" ||
      !["find", "when", "filter", "chart", "compare"].includes(p.view) ||
      (p.places.length === 2 && p.view !== "compare")) return;
  const row = state(p, p.places.map(site => site.locationId));
  if (!comparison) return row;
  if (p.forecast || p.places.length !== 1) return;
  if (comparison.kind === "dates" && comparison.dates.includes(p.date))
    return { ...row, compareDate: comparison.dates.find(d => d !== p.date) };
  if (comparison.kind === "hours" && comparison.dates[0] === p.date && comparison.slots.includes(p.hour))
    return { ...row, compareHour: comparison.slots.find(h => h !== p.hour) };
}

// Only map observations cross the wire. A clarification leaves the previous
// observations intact. A manual edit starts a new history at the edited map.
export function b45Input(text: string, log: Entry[], current: SharedSelection, today: string): B45Request {
  const history: Row[] = [];
  const last = log.at(-1);
  let pending: B45Request["pending"];
  if (last?.result === current) {
    if (last.issue && !last.manual)
      pending = b45Request.shape.pending.safeParse(last.request?.b45?.id).data;
    for (const entry of log) {
      if (entry.manual) history.length = 0;
      if (entry.issue || entry.request?.b45ReadOnly) continue;
      const row = entry.result.version === current.version && observation(entry);
      if (!row) {
        history.length = 0;
        continue;
      }
      if (/じゃなく|ではなく|やっぱり|訂正|^いや[、,]/.test(entry.query ?? "")) history.pop();
      const prior = history.at(-1);
      if (!sameState(prior, row) || prior?.compareDate !== row.compareDate || prior?.compareHour !== row.compareHour)
        history.push(row);
    }
  }
  // The initial pair of map pins is not a user selection.
  if (!history.length) history.push(state(current, []));
  return b45Request.parse({ b45: true, phase: "submit", today, text, history: history.slice(-8),
    ...(pending && { pending }) });
}

export async function requestB45(auth: PreviewAuthValue, body: B45Request, signal: AbortSignal) {
  signal.throwIfAborted();
  const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
  if (!auth.token || auth.guest || auth.eventOpen || !origin || !teamOrigin.test(origin))
    throw Error("Conversation unavailable");
  const input = b45Request.parse(body);
  const choices = b45Choices(input);
  const response = await fetch(origin + "/conversation", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { authorization: "Bearer " + auth.token, "content-type": "application/json" },
    body: JSON.stringify(input), signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]),
  });
  await requireReply(response, true, auth);
  const reply = await response.json();
  signal.throwIfAborted();
  if (!choices.some(c => c.id === reply?.id)) throw Error("Invalid B-4 reply");
  return { id: reply.id as string, choices };
}

const ids = b3Sites.map((_, i) => String(i + 1).padStart(2, "0"));
const label = (id: string) => id === "04" ? "北口・中央" : b3Sites[Number(id) - 1];

export function b45Options(askId: string, body: B45Request): { id: string; description: string }[] {
  const now = body.history.at(-1)!;
  const focus = now.places.at(-1);
  if (askId === "ask:age" && focus && !now.forecast) return [
    ...ageLabels.map((description, age) => ({ id: "age:" + age, description })),
    { id: "age:all", description: "全体（指定なし）" },
  ];
  if (askId === "ask:partner" && focus) {
    const recent = [...new Set(body.history.flatMap(row => row.places).reverse())].filter(id => id !== focus);
    const partners = recent.length ? recent : ids.filter(id => id !== focus);
    return partners.map(id => ({ id: "pair:" + id + ":" + focus, description: label(id) + "と" + label(focus) }));
  }
  const places = askId === "ask:north" ? ["03", "04", "05"] : askId === "ask:place" ? ids : [];
  return places.map(id => ({ id: "show:" + id, description: label(id) }));
}

// The model can only return a menu ID. A local click can expand that menu only
// through the exact clarification that was offered for this turn.
export async function applyB45(id: string, body: B45Request, current: SharedSelection,
  data: DemoData, signal: AbortSignal, askId?: string) {
  signal.throwIfAborted();
  const input = b45Request.parse(body);
  const now = input.history.at(-1)!;
  const actual = now.places.length ? observation({ result: current }) : state(current, []);
  if (current.version !== data.version || input.today !== data.calendar.today ||
      !sameState(actual, now) ||
      !b45Choices(input).some(c => c.id === (askId ?? id)) ||
      (askId !== undefined && !b45Options(askId, input).some(c => c.id === id)))
    throw Error("Stale B-4 choice");

  let { date, hour, age, places, compareDate, compareHour } = now;
  let forecast = !!now.forecast;
  const [action, value, partner] = id.split(":");
  if (action === "show" || action === "pair") {
    places = partner ? [value, partner] : [value];
    compareDate = compareHour = undefined;
  } else if (action === "repeat") {
    places = [value];
  } else if (action === "age") {
    age = value === "all" ? null : Number(value);
  } else if (action === "previous" || action === "today") {
    date = action === "previous" ? shiftDate(date, -1) : input.today;
    forecast = !data.calendar.observed.has(date);
    compareDate = undefined;
  } else if (action === "time") {
    hour = Number(value);
    compareHour = undefined;
  } else if (action === "date") {
    compareDate = value;
    compareHour = undefined;
  } else if (action === "hour") {
    compareHour = Number(value);
    compareDate = undefined;
  } else if (action !== "keep") throw Error("Unsupported B-4 choice");

  const sites = places.map(id => {
    const site = data.sites.find(s => s.locationId === id);
    if (!site) throw Error("Unknown site");
    return site;
  });
  if (!sites.length) return;
  let comparison: Comparison | undefined;
  if (compareDate) {
    const [a, b] = [compareDate, date].sort();
    comparison = { kind: "dates", dates: [a, b] };
  } else if (compareHour !== undefined) {
    comparison = { kind: "hours", dates: [date], slots: [compareHour, hour] };
  }

  const dates = comparison?.dates ?? [date];
  const hours = comparison?.kind === "hours" ? comparison.slots : [hour];
  if (dates.some(d => hours.some(h => h < firstObservationHour(d)))) return;
  if (forecast ? age !== null || comparison || !data.calendar.predicted.has(date)
    : dates.some(d => !data.calendar.observed.has(d))) return;
  if (comparison) await data.ensureMeasurements(dates, signal);
  else await data.ensure(date, signal);
  signal.throwIfAborted();
  if (current.version !== data.version) throw Error("Stale B-4 choice");

  const task = selectHour({
    ...current, ...observationWindow(current, date), date, age, forecast, places: sites,
    view: sites.length === 2 ? "compare" : "when", metric: "hour", area: null, areaIds: undefined,
    all: false, baseline: undefined, slots: undefined, zoom: 0,
  }, hour);
  for (const day of dates) {
    if (age !== null && !(data.days.get(day) ?? data.measured.get(day))?.hasAttributes) return;
    if (sites.some(site => hours.some(h => reading(data, { ...task, date: day }, site, h) == null))) return;
  }
  return { task: { ...task, answer: null, goal: null }, comparison, mode: "component" as const, operation: id };
}
