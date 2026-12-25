import { b3Choices, b3Request, type B3Request } from "../../../../src/conversation/b3.js";
import { shiftDate } from "../../../../src/conversation/calendar.js";
import { firstObservationHour } from "../../../../src/conversation/time.js";
import type { PreviewAuthValue } from "../api/client.js";
import { requireReply, teamOrigin } from "./decision.js";
import type { Comparison } from "./period-answer.js";
import { observationWindow, type SharedSelection } from "./selection-state.js";
import { reading, type DemoData } from "./snapshot.js";

type Entry = { result: SharedSelection; manual?: boolean; issue?: string; mode?: string;
  comparison?: Comparison; query?: string };

// Keep the last contiguous scope of confirmed, hourly observations. In particular,
// never use the two default pins or inherit an older place across a manual edit.
export function b3History(log: Entry[], current: SharedSelection): B3Request["history"] {
  const history: B3Request["history"] = [];
  if (log.at(-1)?.result !== current) return history;
  for (const entry of log.slice(-8)) {
    const p = entry.result;
    if (entry.manual) history.length = 0;
    if (entry.issue || entry.comparison || entry.mode === "agent" || p.version !== current.version ||
        p.forecast || p.areaIds || p.area || p.all || p.slots || p.baseline || p.metric !== "hour" ||
        !["find", "when", "filter", "chart", "compare"].includes(p.view) ||
        (p.places.length === 2 && p.view !== "compare")) {
      history.length = 0;
      continue;
    }
    if (/じゃなく|ではなく|やっぱり|訂正/.test(entry.query ?? "")) history.pop();
    history.push({ places: p.places.map(site => site.locationId), date: p.date, hour: p.hour, age: p.age });
  }
  return history;
}

export async function requestB3(auth: PreviewAuthValue, body: B3Request, signal: AbortSignal) {
  const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
  if (!auth.token || auth.guest || auth.eventOpen || !origin || !teamOrigin.test(origin))
    throw Error("Conversation unavailable");
  const choices = b3Choices(body.history);
  const response = await fetch(origin + "/conversation", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { authorization: "Bearer " + auth.token, "content-type": "application/json" },
    body: JSON.stringify(b3Request.parse(body)), signal: AbortSignal.any([signal, AbortSignal.timeout(16000)]),
  });
  await requireReply(response, true, auth);
  const reply = await response.json();
  signal.throwIfAborted();
  if (!choices.some(c => c.id === reply?.id)) throw Error("Invalid B-3 reply");
  return { id: reply.id as string, choices };
}

// Only locally generated operations can become a request. Recheck the current
// selection on confirmation and load real observations before moving the map.
export async function applyB3(id: string, log: Entry[], current: SharedSelection, data: DemoData, signal: AbortSignal) {
  const history = b3History(log, current);
  if (!history.length || current.version !== data.version || id === "none" ||
      !b3Choices(history).some(c => c.id === id)) throw Error("Stale B-3 choice");
  const task = { ...current, view: current.places.length === 2 ? "compare" as const : "when" as const,
    answer: null, goal: null };
  let comparison: Comparison | undefined;
  if (id.startsWith("place:")) {
    const site = data.sites.find(s => s.locationId === id.slice(6));
    if (!site) throw Error("Unknown site");
    task.places = [site, current.places[0]];
    task.view = "compare";
  } else if (id === "previous") {
    task.date = shiftDate(current.date, -1);
    if (task.hour < firstObservationHour(task.date)) return;
    Object.assign(task, observationWindow(current, task.date));
  } else if (id === "age:30") {
    task.age = 3;
  } else if (id.startsWith("date:")) {
    const [a, b] = [id.slice(5), current.date].sort();
    comparison = { kind: "dates", dates: [a, b] };
  } else if (id.startsWith("hour:")) {
    comparison = { kind: "hours", dates: [task.date], slots: [Number(id.slice(5)), task.hour] };
  } else if (id !== "keep") throw Error("Unsupported B-3 choice");

  const dates = comparison?.dates ?? [task.date];
  if (!dates.every(date => data.calendar.observed.has(date))) return;
  if (comparison) await data.ensureMeasurements(dates, signal);
  else await data.ensure(task.date, signal);
  signal.throwIfAborted();
  const hours = comparison?.kind === "hours" ? comparison.slots : [task.hour];
  if (dates.some(date => hours.some(hour => task.places.some(site =>
    reading(data, { ...task, date }, site, hour) == null)))) return;
  return { task, comparison, mode: "component", operation: id, provider: "B-3 · Decisions" };
}
