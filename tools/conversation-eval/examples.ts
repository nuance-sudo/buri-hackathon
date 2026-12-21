import type { Purpose } from "../../src/conversation/contract.js";

export type Split = "calibration" | "holdout";
export interface Conditions {
  site: string; // Selected camera IDs (in order, comma-separated) or area:1 / area:2
  rankingArea?: string | null; // null means all cameras
  day: string;
  hour: number;
  age: number | null;
  forecast: boolean;
  range?: [number, number];
  metric: "hour" | "sum" | "mean" | "peak";
  baseline?: "week" | "usual";
  pair?: [number, number];
}
export interface Answer {
  conditions: Conditions;
  operation: string | null;
  leader?: string;
  view: string;
  clarify: string | null;
  value: number | null;
  unit: string | null;
}
export interface Example {
  id: string;
  group: string;
  split: Split;
  history: string[];
  base: Conditions;
  text: string;
  intent: string;
  expected: Answer;
}
export const at = (site: string, hour: number, patch: Partial<Conditions> = {}): Conditions =>
  ({ site, day: "2026-06-13", hour, age: null, forecast: false, metric: "hour", ...patch });
export const answer = (conditions: Conditions, operation: string, value: number | null, unit = "件", view = "summary"): Answer =>
  ({ conditions, operation, value, unit, view, clarify: null });
export const ask = (conditions: Conditions, clarify: string): Answer =>
  ({ conditions, operation: null, value: null, unit: null, view: "clarificationCard", clarify });

export type Category = "place" | "time" | "context" | "comparison" | "forecast" | "chart" | "analysis" | "proportion";

// An entire group belongs to one split. Labels and values are supplied by the
// author, never computed by the parser or by replaying the candidate.
export function group(category: Category, name: string, history: string[], base: Conditions,
  intent: Purpose, expected: Answer, questions: string[]) {
  return questions.map((text, i) => ({
    id: name + "-" + (i + 1), group: name, category, history, base, text, intent, expected,
  }));
}
