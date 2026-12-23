// Independent labels for the #152 A/B extraction comparison. The application
// must not import this module. The final 100 questions are reserved for scoring.
import { calibration } from "./calibration.js";
import { holdout as previousHoldout } from "./holdout.js";
import { examples as original } from "./cases-v1.js";
import { analysisHoldout } from "./analysis.js";
import { conditionFields, conditionLabel as previousLabel, conditionValues as previousValues,
  type ConditionField, type ConditionOp } from "./condition-labels.js";
import { holdoutV3, type Words } from "./v3-holdout.js";
import type { Category, Example } from "./examples.js";
// @ts-expect-error The original regression fixture is native JS.
import { scenarios } from "../../.agents/skills/toyama-decision-test/scripts/cases.mjs";

export const version = "kanburi-ja-3";
export const examples = [
  ...calibration.map(row => ({ ...row, split: "calibration" as const })),
  ...holdoutV3.map(({ operands, anchors, ...row }) => row),
] satisfies (Example & { category: Category })[];

// Position annotations are independent of the tokenizer. For a range or pair,
// use the complete expression. For two named places, preserve both mentions.
// The operation/value gold labels of the original 50 calibration questions
// remain unchanged.
const calibrationWords: Record<string, Words[]> = {
  "cal-cic": [{ place: ["CICビル"] }, { place: ["シック"] }, { place: ["CIC"], time: ["朝8時"] }],
  "cal-south-rotary": [
    { place: ["南口ロータリー"] }, { place: ["南口ロータリー"] }, { place: ["南口のロータリー"] },
  ],
  "cal-area-to-camera": [{ place: ["マリエ富山"] }, { place: ["マリエ富山"] }],
  "cal-evening-clock": [{ time: ["夜7時"] }, { time: ["19時台"] }, { time: ["十九時"] }],
  "cal-morning-window": [
    { time: ["朝8時から10時台まで"], metric: ["合計"] },
    { time: ["8:00から11:00まで"], metric: ["累計"] },
  ],
  "cal-dated-evening": [
    { date: ["6月6日"], time: ["夜8時台"] },
    { date: ["六月六日"], time: ["二十時"] },
  ],
  "cal-inherited-age": [{ time: ["1時間遅らせて"] }, { time: ["午前9時"] }, { time: ["9時台"] }],
  "cal-corrected-filter": [
    { age: ["性別の絞り込みはもう外して"] },
    { age: ["男女合わせた"] },
    { age: ["女性だけという指定をリセット"] },
  ],
  "cal-keep-past-window": [{ place: ["南口ロータリー"] }, { place: ["南口ロータリー"] }],
  "cal-ambiguous-next": [{}, {}],
  "cal-evening-week": [
    { baseline: ["一週間前"] },
    { baseline: ["前の週"], time: ["18時台"] },
    { baseline: ["先週土曜"], date: ["今日"] },
  ],
  "cal-normal-morning": [
    { baseline: ["普段の土曜日"], time: ["朝8時台"] },
    { baseline: ["いつもの土曜日"], date: ["今朝"], time: ["8時"] },
    { baseline: ["過去4週の土曜日"] },
  ],
  "cal-evening-pair": [
    { time: ["18時台と20時台"], baseline: ["18時台と20時台"] },
    { time: ["夕方6時と夜8時"], baseline: ["夕方6時と夜8時"] },
  ],
  "cal-forecast-morning": [
    { forecast: ["予測値"], time: ["9時台"] },
    { forecast: ["予想されていた"], time: ["朝9時"] },
    { forecast: ["予測"], time: ["時刻は変えずに"] },
  ],
  "cal-forecast-sex": [
    { forecast: ["予測値"], age: ["男性"], time: ["18時台"] },
    { forecast: ["予測"], age: ["男性"] },
  ],
  "cal-marie-series": [{}, { place: ["マリエ"] }, { time: ["夕方6時台"] }],
  "cal-market-peak": [{ metric: ["ピーク"] }, { metric: ["最大"] }],
  "cal-increase-evidence": [{}, {}, {}],
  "cal-one-hour-shop": [{}, {}],
  "cal-tasting-ratio": [{ ratio: ["10パーセント"] }],
  "cal-evening-change-rate": [{ baseline: ["前週"] }],
};
const calibrationById = new Map(Object.entries(calibrationWords).flatMap(([group, labels]) =>
  labels.map((words, i) => [group + "-" + (i + 1), words] as const)));
const finalById = new Map(holdoutV3.map(row => [row.id, row]));
const byId = new Map(examples.map(row => [row.id, row]));

function get(id: string) {
  const row = byId.get(id);
  if (!row) throw Error("Missing v3 example: " + id);
  return row;
}

export function conditionLabel(id: string): Record<ConditionField, ConditionOp> {
  if (get(id).split === "calibration") return previousLabel(id);
  const operands = finalById.get(id)!.operands;
  return Object.fromEntries(conditionFields.map(field => {
    const value = operands[field];
    return [field, value == null ? "KEEP" : value === "CLEAR" || value === "UNKNOWN" ? value : "SET"];
  })) as Record<ConditionField, ConditionOp>;
}

export const labels = conditionLabel;

export function conditionValues(id: string): Partial<Record<ConditionField, string>> {
  if (get(id).split === "calibration") return previousValues(id);
  return Object.fromEntries(Object.entries(finalById.get(id)!.operands)
    .filter(([, value]) => value !== "CLEAR" && value !== "UNKNOWN"));
}

// UTF-16 offsets use the exact submitted text, even with full-width characters.
// Require a unique occurrence so repeated wording cannot silently select the
// revoked operand. A field can use two disjoint mentions.
export function spans(id: string): Partial<Record<ConditionField, [number, number][]>> {
  const row = get(id);
  const words = row.split === "calibration" ? calibrationById.get(id) : finalById.get(id)?.anchors;
  if (!words) throw Error("Missing v3 position annotation: " + id);
  const result: Partial<Record<ConditionField, [number, number][]>> = {};
  for (const field of conditionFields) {
    if (!words[field]) continue;
    result[field] = words[field].map(word => {
      const start = row.text.indexOf(word);
      if (!word || start < 0 || start !== row.text.lastIndexOf(word))
        throw Error("Missing or ambiguous span " + id + " " + field);
      return [start, start + word.length];
    });
  }
  return result;
}

const allocation: Record<Category, [number, number]> = {
  place: [8, 15], time: [7, 15], context: [10, 20], comparison: [8, 15],
  forecast: [5, 10], chart: [5, 10], analysis: [5, 10], proportion: [2, 5],
};
const normalize = (text: string) => text.normalize("NFKC").replace(/[\p{P}\p{Z}\s]/gu, "").toLowerCase();

export function validateV3() {
  const prior = new Set([...original, ...previousHoldout, ...analysisHoldout,
    ...scenarios.flatMap((scenario: { steps: { text: string }[] }) => scenario.steps)].map(row => normalize(row.text)));
  const ids = new Set<string>();
  const questions = new Set<string>();
  const groups = new Map<string, string>();
  for (const row of examples) {
    const key = normalize(row.text);
    if (ids.has(row.id) || questions.has(key) || (row.split === "holdout" && prior.has(key)))
      throw Error("Duplicate v3 ID or question: " + row.id);
    if (groups.has(row.group) && groups.get(row.group) !== row.split)
      throw Error("V3 scenario leakage: " + row.group);
    ids.add(row.id);
    questions.add(key);
    groups.set(row.group, row.split);

    const operations = conditionLabel(row.id);
    const values = conditionValues(row.id);
    const positions = spans(row.id);
    for (const field of conditionFields) {
      if ((operations[field] === "SET") !== (values[field] !== undefined) ||
          (operations[field] !== "KEEP" && !positions[field]?.length))
        throw Error("Inconsistent v3 annotation: " + row.id + " " + field);
    }
  }
  for (const [category, [calibrationCount, holdoutCount]] of Object.entries(allocation)) {
    if (examples.filter(r => r.category === category && r.split === "calibration").length !== calibrationCount ||
        examples.filter(r => r.category === category && r.split === "holdout").length !== holdoutCount)
      throw Error("Incorrect v3 topic allocation: " + category);
  }
  if (examples.length !== 150 || calibrationById.size !== 50)
    throw Error("Incorrect v3 dataset size");
}
