import { compareValues } from "../../../../src/conversation/operations.js";
import { readTools } from "./read-tools.js";
import type { Location } from "../../../../src/contracts/models.js";
import type { DemoData } from "./snapshot.js";
import type { Plan } from "./read-tools.js";

export type Comparison =
  | { kind: "hours"; dates: [string]; slots: [number, number] }
  | { kind: "forecast"; dates: [string] }
  | { kind: "dates"; dates: [string, string] }
  | { kind: "weekday"; dates: string[] };

export const comparisonLabels = {
  weekday: "平日平均", forecast: "予測と実測の比較", dates: "日付別の比較", hours: "時刻別の比較",
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const num = (n: number) => n.toLocaleString("ja-JP");

export function periodAnswer(
  data: DemoData, plan: Plan, comparison: Comparison, condition: string, name: (site: Location) => string,
) {
  const { kind, dates } = comparison;
  const { read } = readTools(data);
  const groups = plan.areaIds
    ? plan.areaIds.map(id => ({
        name: id === "1" ? "富山駅周辺" : "総曲輪・西町",
        sites: data.sites.filter(s => s.areaId === id),
      }))
    : plan.places.map(site => ({ name: name(site), sites: [site] }));
  // Combine complete site sums before rounding an hourly mean.
  const sumPlan: Plan = plan.metric === "mean" ? { ...plan, metric: "sum" } : plan;
  const hours = plan.metric === "mean" ? plan.to - plan.from + 1 : 1;
  const unit = plan.metric === "mean" ? "件/時" : "件";
  const refs = [
    "富山市 AI カメラの延べ通過数です。同じ人の往復も数えます。欠測は0件に含めません。",
    "地図は" + plan.date + (plan.forecast ? "の予測です。" : "の実測です。"),
  ];
  const forecast = kind === "forecast";
  const weekday = kind === "weekday";
  const [first, last] = dates;
  const slots = comparison.kind === "hours" ? comparison.slots : null;
  const label = comparisonLabels[kind];
  const meta = { label, condition, refs };
  if (forecast || plan.forecast) {
    const model = data.predictions.get(first)?.models[0];
    if (model) refs.push(model.label + " ・ 発行 " + model.issuedAt);
    if (forecast && (!data.predictions.has(first) || !data.calendar.observed.has(first))) {
      const reason = !data.predictions.has(first) ? "予測が未発行" : "実測が未到着";
      return { ...meta, body: first + "は" + reason + "のため比較できません。" };
    }
  }
  const columns = slots ? slots.map(hour => ({ date: first, hour, forecast: plan.forecast }))
    : forecast ? [{ date: first, forecast: true }, { date: first, forecast: false }]
    : dates.map(date => ({ date, forecast: false }));
  const rows = groups.map(group => {
    const values = group.sites.map(site => ({
      site, counts: columns.map(column => read({ ...sumPlan, ...column }, site)),
    }));
    // Use the same cameras on both sides. Weekday averages omit incomplete days.
    const used = weekday ? values : values.filter(row => row.counts.every(n => n != null));
    refs.push(group.name + "（" + used.length + "/" + values.length + "地点） " +
      used.map(row => row.site.displayName).join(" / "));
    const totals = columns.map((_, i) => {
      let total = 0;
      for (const row of used) {
        const value = row.counts[i];
        if (value == null) return null;
        total += value;
      }
      return used.length ? total / hours : null;
    });
    if (weekday) {
      const valid = totals.filter(n => n != null);
      const avg = valid.length ? round1(valid.reduce((a, b) => a + b, 0) / valid.length) : null;
      refs.push(group.name + "　" + dates.map((d, i) => d + " " + (totals[i] == null ? "欠測" : num(round1(totals[i])) + unit)).join("、"));
      return [group.name, avg == null ? "欠測" : num(avg) + unit, valid.length + "/" + dates.length + "日"];
    }
    if (totals[0] == null || totals[1] == null) return [group.name, "—", "—", "—"];
    const a = round1(totals[0]), b = round1(totals[1]);
    const diff = round1(compareValues(totals[0], totals[1]).difference!);
    return [group.name, num(a) + unit, num(b) + unit, (diff > 0 ? "+" : "") + num(diff) + unit];
  });
  if (weekday) return {
    ...meta,
    body: "直近の月〜金（祝日を含む）のうち、全対象地点の指定時間がそろった日を平均しました。地図は" + plan.date + "の実測です。",
    table: { head: ["対象", "平日平均", "有効日数"], rows },
  };
  const [left, right] = slots ? slots.map(t => t + "時台") : forecast ? ["予測", "実測"] : [first, last];
  return {
    ...meta,
    body: rows.every(row => row[3] === "—") ? "両方の値がそろう地点がないため比較できません。" :
      "両方の値がそろう地点で差（" + right + " − " + left + "）を計算しました。",
    table: { head: ["対象", left, right, "差"], rows },
  };
}
