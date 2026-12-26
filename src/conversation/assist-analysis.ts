import { z } from "zod";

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
}).refine(plan => (plan.operation === "above") === (plan.threshold !== null));

export type AssistAnalysis = z.infer<typeof assistAnalysis>;
