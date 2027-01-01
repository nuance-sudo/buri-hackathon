import { sanno } from "../../../../src/events/intake.js";
export { sanno };
import { editions } from "../event-history.js";
import { straightLineRing } from "../tram/analysis.js";
import type { Position } from "./geometry.js";

// Reference points from docs/map-prototype.html#calendar-events.
// Radii and the Sanno envelope are visual approximations, not site boundaries.
const plaza = straightLineRing([137.214615, 36.689072], 80);
const castle = straightLineRing([137.21228, 36.692028], 175);
const kansui = straightLineRing([137.21376, 36.708549], 220);
const ranges = new Map<string, Position[]>([
  ["山王祭", sanno], ["花と緑", plaza], ["スゴ技", plaza], ["流域祭", plaza],
  ["Xmas", plaza], ["グルーヴ", castle], ["城彩", castle],
  ["環水花火", kansui], ["BS富山", kansui],
]);

export function eventAreas(date?: string) {
  return editions.flatMap(event => {
    const ring = ranges.get(event.label);
    return date && ring && event.dates.includes(date) ? [{ event, ring }] : [];
  });
}

export type AreaFocus = {
  ring: Position[];
  venue: string;
  occurrenceId?: string;
  additional?: {ring:Position[]; venue:string; occurrenceId?:string}[];
};

export type AreaSummary = {
  eventId?:string;
  occurrenceId?:string;
  name:string;
  venue:string;
  start:string;
  end?:string;
  startAt?:string;
  endAt?:string;
  category?:string;
  admission?:"free"|"paid"|"mixed";
  sources:string[];
};
