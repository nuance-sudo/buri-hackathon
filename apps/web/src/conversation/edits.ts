import { activeConditions, correctionFor } from "../../../../src/conversation/corrections.js";
import { aliases } from "./place-aliases.js";
import { clearTimeFilter, type Time } from "../../../../src/conversation/time.js";

const place = aliases.flatMap(x => x.split("|")).sort((a, b) => b.length - a.length)
  .map(word => word.replace(/[.*+?^$(){}|[\]\\]/g, "\\$&")).join("|");
const correctPlace = correctionFor(place);
export function activeTerms(q: string) {
  return correctPlace(activeConditions(q));
}

// A cleared window and a newly specified window have different cursor semantics.
export function timePatch(time: Time, q: string, hour: number, first: number) {
  if (time.kind === "range") return { from: time.from, to: time.to,
    hour: clearTimeFilter.test(q) ? Math.max(first, hour) : time.from };
  if (time.kind === "hour" || time.kind === "pair")
    return { hour: time.kind === "hour" ? time.hour : time.slots[0], from: first, to: 23 };
  return {};
}
