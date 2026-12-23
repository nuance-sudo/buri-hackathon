export const fields = { place: "地点またはエリア", date: "日付", time: "時刻・時間帯", age: "年代・性別",
  metric: "集計方法", baseline: "比較基準", ratio: "試算する割合", forecast: "予測・実測" };
export const meaning = { time: ["hour", "range", "pair"], metric: ["hour", "sum", "mean", "peak"],
  baseline: ["week", "usual", "pair"], forecast: ["forecast", "observed"] };
export const question = (name, instructions, values) => ({ type: "choice", name, instructions,
  choices: values.map(value => ({ value, description: value })) });
export const answers = raw => Object.fromEntries(Object.entries(raw).map(([key, v]) => [key, v.choice]));

export function checked(questions, raw, review = false) {
  if (!raw || Object.keys(raw).length !== questions.length) throw Error("Incomplete choices");
  return Object.fromEntries(questions.map(q => {
    const value = raw[q.name];
    const choice = review ? value : value?.choice, confidence = value?.confidence ?? null;
    if (!q.choices.some(c => c.value === choice) ||
        !(confidence === null || (Number.isFinite(confidence) && confidence >= 0 && confidence <= 1)))
      throw Error("Out of domain");
    return [q.name, { choice, confidence }];
  }));
}
