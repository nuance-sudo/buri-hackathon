import { calibration } from "./calibration.js";
import { holdout } from "./holdout.js";
import type { Example as BaseExample, Category } from "./examples.js";

export type { Answer, Conditions, Split } from "./examples.js";
export type Example = BaseExample & { category?: Category };
export const version = "kanburi-ja-2";
export const examples = [
  ...calibration.map(row => ({ ...row, split: "calibration" as const })),
  ...holdout.map(row => ({ ...row, split: "holdout" as const })),
] satisfies Example[];
