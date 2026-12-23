// The selector returns evidence, never a proposed map or display plan.
// Reparse after resolving corrections.
import { z } from "zod";
import { purpose as purposeSchema } from "../../../../src/conversation/contract.js";
import { originalPlaceEvidence } from "./candidates.js";
import { readTime, firstObservationHour } from "../../../../src/conversation/time.js";
import type { Turn, Purpose } from "../../../../src/conversation/contract.js";
import type { ConditionField } from "../../../../src/conversation/conditions.js";

export type Picked = { field: ConditionField; op: string; meaning?: string; span: string };
const picked = z.strictObject({
  field: z.enum(["place", "date", "forecast", "time", "age", "metric", "baseline", "ratio"]),
  op: z.enum(["SET", "KEEP", "CLEAR"]),
  meaning: z.enum(["hour", "range", "pair", "sum", "mean", "peak", "week", "usual", "forecast", "observed", "unavailable"]).optional(),
  span: z.string().regex(/^T\d{1,3}_\d{1,3}$/),
});
export const extractedSelection = z.union([z.strictObject({ ask: z.literal(true) }),
  z.strictObject({ purpose: purposeSchema, picks: z.array(picked).max(8)
    .refine(picks => new Set(picks.map(p => p.field)).size === picks.length) })]);

export function validExtraction(text: string, picks: Picked[]) {
  return picks.every(p => {
    const match = /^T(\d+)_(\d+)$/.exec(p.span);
    return !!match && Number(match[1]) < Number(match[2]) &&
      Number(match[2]) <= text.length && !!text.slice(Number(match[1]), Number(match[2])).trim();
  });
}

// Validate the selected location in context before reading data from a map
// resolved using the fragment alone.
export function verifiedPlace(text: string, picks: Picked[], t: Turn) {
  const place = picks.find(p => p.field === "place");
  if (t.candidate.areaIds || t.candidate.view === "rank") return true;
  if (!place || place.op === "KEEP") return originalPlaceEvidence(text, undefined, t.base.places);
  if (place.op !== "SET") return false;
  const match = /^T(\d+)_(\d+)$/.exec(place.span);
  return !!match && originalPlaceEvidence(text, [Number(match[1]), Number(match[2])], t.candidate.places);
}
// Compile just the chosen operands. Old mentions must not be visible to
// the calendar, location and clock normalizers, even in a mixed correction.
export function selectedText(text: string, picks: Picked[], purpose: Purpose) {
  const ranges: [number, number][] = [];
  for (const pick of picks) {
    if (pick.op === "KEEP") continue;
    const match = /^T(\d+)_(\d+)$/.exec(pick.span);
    if (!match || +match[1] >= +match[2] || +match[2] > text.length) return "";
    ranges.push([+match[1], +match[2]]);
  }
  if (!ranges.length) return text;
  const merged: [number, number][] = [];
  for (const span of ranges.sort((a,b) => a[0] - b[0])) {
    const last = merged.at(-1);
    if (last && last[1] > span[0]) last[1] = Math.max(last[1], span[1]);
    else merged.push(span);
  }
  const operands = merged.map(([start, end]) => text.slice(start, end)).join("、").replace(/トータル/g, "合計");
  const suffix = {
    "read.value": "", "read.series": "のグラフ", "compare.difference": "を比較",
    "compare.rate": "の増減率", "rank.order": /出店|下見/.test(text) ? "で1時間だけ出店するなら？" :
      /ピーク|最大/.test(operands) ? "のグラフ" : "のランキング",
    "derive.proportion": /試食/.test(text) ? "で試食を何個準備する？" : "を試算",
    "explain.result": "の増減の理由は？", clarify: "",
  }[purpose];
  return operands + suffix;
}

export function confirmed(t: Turn, picks: Picked[], original: string, pending?: string) {
  const specs = t.conditions ?? [];
  for (const p of picks) {
    const match = /^T(\d+)_(\d+)$/.exec(p.span);
    if (!match || +match[1] >= +match[2] || +match[2] > original.length) return false;
    const phrase = original.slice(+match[1], +match[2]);
    const spec = specs.find(s => s.field === p.field);
    if (p.op === "KEEP" && !spec) continue;
    if (!spec || p.op !== spec.op || p.op === "UNKNOWN") return false;
    if (p.op !== "SET") continue;
    const candidate = spec.candidates[0];
    if (!candidate || candidate.source !== "text") return false;
    const evidence = t.text.slice(...candidate.span);
    const normalized = phrase.replace(/トータル/g, "合計");
    if (!normalized.includes(evidence) && !evidence.includes(normalized)) return false;
    if (p.field === "time") {
      const time = readTime(phrase, t.base.hour, pending, firstObservationHour(t.candidate.date));
      if (time.kind !== p.meaning || time.kind === "ask" || time.kind === "inherit") return false;
      if (time.kind === "hour" && time.hour !== t.candidate.hour) return false;
      if (time.kind === "pair" && String(time.slots) !== String(t.slots)) return false;
      if (time.kind === "range" && (time.from !== t.candidate.from || time.to !== t.candidate.to)) return false;
    }
    if (p.field === "forecast" && p.meaning !== (t.candidate.forecast ? "forecast" : "observed")) return false;
    if (p.field === "metric" && p.meaning !== t.candidate.metric) return false;
    if (p.field === "baseline" && p.meaning !== (t.slots ? "pair" : t.candidate.baseline)) return false;
  }
  return specs.every(s => picks.some(p => p.field === s.field) ||
    (pending && s.candidates[0]?.source === "pending"));
}
