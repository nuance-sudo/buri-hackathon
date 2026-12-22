// Evaluation-only annotations for kanburi-ja-2, in the original order within
// each group. Keep this module independent from the parser, router and replay.
// A literal value means SET, even if the same value was already selected.
// No entry means KEEP. CLEAR and UNKNOWN are explicit and carry no value.
export const conditionFields = ["place", "date", "forecast", "time", "age", "metric", "baseline", "ratio"] as const;
export type ConditionField = typeof conditionFields[number];
export type ConditionOp = "KEEP" | "SET" | "CLEAR" | "UNKNOWN";
type Values = {
  place: string;
  date: `${number}-${number}-${number}`;
  forecast: "true" | "false";
  time: `h${number}` | `range:${number}-${number}` | `pair:${number},${number}`;
  age: `${number}`;
  metric: "hour" | "sum" | "mean" | "peak";
  baseline: "week" | "usual" | "pair";
  ratio: `${number}`;
};
type Annotation = { [K in ConditionField]?: Values[K] | "CLEAR" | "UNKNOWN" };

// Label the requested operands, not the committed map. A clarification can
// leave all conditions unchanged despite explicit, incompatible operands.
// A computed winner, hour or recommendation is an output, not a user choice.
const keep = {};
const week = { baseline: "week" } as const;
const usual = { baseline: "usual" } as const;
const peak = { metric: "peak" } as const;
const forecast = { forecast: "true" } as const;
const observed = { forecast: "false" } as const;
const allAges = { age: "CLEAR" } as const;
const morning = { time: "range:8-10", metric: "sum" } as const;
const datedEvening = { date: "2026-06-06", time: "h20" } as const;
const eveningPair = { time: "pair:18,20", baseline: "pair" } as const;
const earlierSaturday = { date: "2026-06-06", time: "h11" } as const;
const lunch = { time: "range:11-13", metric: "sum" } as const;
const mean = { time: "range:11-12", metric: "mean" } as const;
const incomplete = { time: "UNKNOWN", metric: "sum" } as const;
const noonPair = { time: "pair:11,14", baseline: "pair" } as const;
const groups: Record<string, Annotation[]> = {
  // Calibration
  "cal-cic": [{ place: "12" }, { place: "12" }, { place: "12", time: "h8" }],
  "cal-south-rotary": [{ place: "10" }, { place: "10" }, { place: "10" }],
  "cal-area-to-camera": [{ place: "11" }, { place: "11" }],
  "cal-evening-clock": [{ time: "h19" }, { time: "h19" }, { time: "h19" }],
  "cal-morning-window": [morning, morning],
  "cal-dated-evening": [datedEvening, datedEvening],
  "cal-inherited-age": [{ time: "h9" }, { time: "h9" }, { time: "h9" }],
  "cal-corrected-filter": [allAges, allAges, allAges],
  "cal-keep-past-window": [{ place: "10" }, { place: "10" }],
  // Unknown intent does not identify any particular field to change.
  "cal-ambiguous-next": [keep, keep],
  "cal-evening-week": [week, { ...week, time: "h18" }, { ...week, date: "2026-06-13" }],
  "cal-normal-morning": [{ ...usual, time: "h8" }, { ...usual, date: "2026-06-13", time: "h8" }, usual],
  "cal-evening-pair": [eveningPair, eveningPair],
  "cal-forecast-morning": [{ ...forecast, time: "h9" }, { ...forecast, time: "h9" }, forecast],
  "cal-forecast-sex": [{ ...forecast, age: "8", time: "h18" }, { ...forecast, age: "8" }],
  "cal-marie-series": [keep, { place: "11" }, { time: "h18" }],
  "cal-market-peak": [peak, peak],
  "cal-increase-evidence": [keep, keep, keep],
  "cal-one-hour-shop": [keep, keep],
  "cal-tasting-ratio": [{ ratio: "10" }],
  "cal-evening-change-rate": [week],

  // Holdout
  "plaza-camera": [{ place: "14" }, { place: "14" }, { place: "14" }],
  "base-spelling": [{ place: "19" }, { place: "19" }, { place: "19" }],
  // Adding cameras in a district does not request a sum over time.
  "district-total": [{ place: "area:2" }, { place: "area:2" }, { place: "area:2" }],
  "single-camera": [{ place: "14" }, { place: "14" }, { place: "14" }],
  "station-corridor": [{ place: "07" }, { place: "07" }, { place: "07", time: "h12" }],
  "earlier-saturday": [earlierSaturday, earlierSaturday, { date: "2026-06-06", ...observed }],
  "lunch-count": [lunch, lunch, lunch],
  "mean-two-slots": [mean, mean, mean],
  "missing-slot": [{ time: "h14" }, { time: "h14" }],
  "zero-after-gap": [{ time: "h15" }, { time: "h15" }],
  "unfinished-window": [incomplete, incomplete],
  "correct-age": [{ age: "3" }, { age: "3" }, { age: "3" }],
  "keep-age-and-date": [{ place: "26" }, { place: "26" }, { place: "26" }],
  "keep-window": [{ place: "09" }, { place: "09" }, { place: "09" }],
  "replace-clock": [{ time: "h13" }, { time: "h13" }, { time: "h13" }],
  "revoke-age": [allAges, allAges, allAges],
  "next-slot": [{ time: "h13" }, { time: "h13" }, { time: "h13" }],
  "one-endpoint": [{ time: "h11" }, { time: "h11" }],
  "week-plaza": [week, week, week],
  "week-zero": [week, week, { ...week, time: "h15" }],
  "usual-transit": [usual, usual, usual],
  "noon-pair": [noonPair, noonPair, noonPair],
  "two-cameras": [{ place: "20,14" }, { place: "20,14" }, { place: "20,14" }],
  "zero-to-forecast": [{ ...forecast, time: "h15" }, forecast, forecast],
  "return-to-count": [observed, { ...observed, time: "h11" }, observed],
  "predicted-series": [forecast, { ...forecast, time: "h12" }],
  "unsupported-band": [{ ...forecast, age: "2" }, { ...forecast, age: "2" }],
  "graph-clock": [{ time: "h15" }, { time: "h15" }, { time: "h15" }],
  "graph-with-age": [keep, { age: "3" }],
  "peak-across-gap": [peak, peak, peak],
  // Ranking scope belongs to the question. Neither row selects a camera.
  "busiest-site": [{ time: "h13" }, { time: "h13" }],
  "more-passages": [keep, week, keep],
  "fewer-passages": [keep, keep, keep],
  "street-stall": [keep, keep],
  "short-visit": [keep, keep],
  "handouts": [{ ratio: "5" }, { ratio: "5" }],
  "drop-rate": [{ date: "2026-06-13" }, week],
  "unclear-factor": [{ ratio: "6" }],
};

const byId = new Map(Object.entries(groups).flatMap(([group, rows]) =>
  rows.map((row, i) => [group + "-" + (i + 1), row] as const)));
export const conditionIds = [...byId.keys()];

function annotation(id: string) {
  const row = byId.get(id);
  if (!row) throw Error("Missing condition annotation: " + id);
  return row;
}

export function conditionLabel(id: string): Record<ConditionField, ConditionOp> {
  const row = annotation(id);
  const ops = {} as Record<ConditionField, ConditionOp>;
  for (const field of conditionFields) {
    const v = row[field];
    ops[field] = v === undefined ? "KEEP" : v === "CLEAR" || v === "UNKNOWN" ? v : "SET";
  }
  return ops;
}

export function conditionValues(id: string): Partial<Record<ConditionField, string>> {
  return Object.fromEntries(Object.entries(annotation(id)).filter(([, v]) => v !== "CLEAR" && v !== "UNKNOWN"));
}
