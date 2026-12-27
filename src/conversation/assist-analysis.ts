import { cameraNames } from "./assist.js";
import { ageLabels } from "../passages/attributes.js";
import { z } from "zod";

// A time to discover is not a missing time filter.
export function afterWorkPeak(text: string) {
  const q = text.normalize("NFKC").replace(/\s/g, "");
  return /仕事帰り|会社帰り|退勤後|仕事を上がった後|仕事終わり|帰宅ラッシュ/.test(q)
    && /狙う|多[いかくそ]|混[むみん]|ピーク|最多/.test(q)
    && /何時|いつ|時間帯|ピーク|時刻/.test(q);
}

// Both the Web Function and the browser validate this plan. The client owns
// the dates, cameras, measurements, and result. Only the threshold is numeric.
const caption = z.string().trim().min(1).max(120).refine(value => {
  const prose = value.normalize("NFKC").replace(/1時間|2地点/g, "");
  return /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}々ー、。「」『』()・?! ]+$/u.test(prose)
    && !/[〇零一二三四五六七八九十百千万億]+(?:件|人|時台|割|パーセント)/u.test(prose);
});

export const assistAnalysis = z.strictObject({
  operation: z.enum(["min_gap", "max_gap", "peak", "low", "rank", "above", "week_gain", "clarify", "unsupported"]),
  text: caption,
  view: z.enum(["bars", "table"]),
  threshold: z.int().min(0).max(1_000_000_000).nullable(),
}).refine(plan => plan.operation === "week_gain" || (plan.operation === "above") === (plan.threshold !== null));

export type AssistAnalysis = z.infer<typeof assistAnalysis>;

// Only structured selection fields and the last successful operation cross the wire.
export const attributeLabels = [...ageLabels,"男性","女性"] as const;
const scope = z.strictObject({
  places: z.array(z.enum(cameraNames)).max(2),
  dates: z.array(z.iso.date()).min(1).max(7),
  from: z.int().min(0).max(23), to: z.int().min(0).max(23),
  attribute: z.enum(["全体",...attributeLabels]),
}).refine(v => v.from <= v.to);
export const analysisContext = z.strictObject({
  selection: scope,
  previous: z.strictObject({operation: assistAnalysis.shape.operation, scope}).optional(),
  followUp: z.enum(["reverse", "week", "attribute"]).optional(),
}).refine(v => !v.followUp || !!v.previous);
export type AnalysisContext = z.infer<typeof analysisContext>;
