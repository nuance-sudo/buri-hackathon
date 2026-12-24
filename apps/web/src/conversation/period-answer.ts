import { weekday as dayName } from "../../../../src/conversation/usual.js";
import { compareValues } from "../../../../src/conversation/operations.js";
import { readTools } from "./read-tools.js";
import type { Location } from "../../../../src/contracts/models.js";
import type { DemoData } from "./snapshot.js";
import type { Plan } from "./read-tools.js";

export type Comparison =
  | { kind: "hours"; dates: [string]; slots: [number, number] }
  | { kind: "forecast"; dates: [string] }
  | { kind: "dates"; dates: [string, string]; explain?: boolean }
  | { kind: "weekday"; dates: string[] };

export const comparisonLabels = {
  weekday: "平日平均", forecast: "予測と実測の比較", dates: "日付別の比較", hours: "時刻別の比較",
};

const round1 = (n: number) => Math.round(n * 10) / 10;
const num = (n: number) => n.toLocaleString("ja-JP");

function weatherAt(data: DemoData, [a, b]: [string, string], hour: number) {
  const parts: string[] = [];
  for (const [key, label, unit] of [["air_temperature_c", "気温", "℃"], ["precipitation_mm", "降水量", "mm"]]) {
    const observations = [a, b].map(date => data.weatherByDate.get(date)?.find(row =>
      row.hourJst === hour && row.metricKey === key && ["normal", "quasi_normal"].includes(row.qualityFlag)));
    const [before, after] = observations;
    if (before?.value != null && after?.value != null && before.stationId === after.stationId)
      parts.push(label + "は" + before.value + unit + "から" + after.value + unit);
  }
  return parts.length ? hour + "時の" + parts.join("、") + "でした。" : "この時間の気象データは両日分そろっていません。";
}

export function periodAnswer(
  data: DemoData, plan: Plan, comparison: Comparison, condition: string, name: (site: Location) => string,
): {
  label: string; condition: string; refs: string[]; body: string;
  table?: { head: string[]; rows: string[][] };
} {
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
  const details: string[] = [];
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
    const change = compareValues(totals[0], totals[1]);
    const diff = round1(change.difference!);
    if (comparison.kind === "dates") {
      const rate = change.percent === null ? "基準が0件のため増減率は算出できません" :
        (change.percent > 0 ? "+" : "") + num(round1(change.percent)) + "%";
      details.push(group.name + "は" + (diff === 0 ? "同じ値" :
        num(Math.abs(diff)) + unit + (diff > 0 ? "増加" : "減少")) + "（" + rate + "）。");
      if (comparison.explain) {
        // Use the exact cohort from the totals, including for area comparisons.
        const start = plan.metric === "hour" ? plan.hour : plan.from;
        const end = plan.metric === "hour" ? plan.hour : plan.to;
        let largest = 0, peak = start;
        for (let hour = start; hour <= end; hour++) {
          const delta = used.reduce((sum, { site }) => sum +
            read({ ...plan, date: last }, site, hour)! - read({ ...plan, date: first }, site, hour)!, 0);
          if (Math.abs(delta) > Math.abs(largest)) { peak = hour; largest = delta; }
        }
        if (end > start && largest !== 0)
          details.push("差が最も大きいのは" + peak + "時台で、" + num(Math.abs(largest)) + "件" +
            (largest > 0 ? "増えました。" : "減りました。"));
        if (largest !== 0 || start === end) details.push(weatherAt(data, comparison.dates, peak));
      }
    }
    return [group.name, num(a) + unit, num(b) + unit, (diff > 0 ? "+" : "") + num(diff) + unit];
  });
  if (weekday) return {
    ...meta,
    body: "直近の月〜金（祝日を含む）のうち、全対象地点の指定時間がそろった日を平均しました。地図は" + plan.date + "の実測です。",
    table: { head: ["対象", "平日平均", "有効日数"], rows },
  };
  if (comparison.kind === "dates" && details.length) {
    const heading = first + "（" + dayName(first) + "）から" + last + "（" + dayName(last) + "）にかけて、";
    if (comparison.explain) {
      if (dayName(first) !== dayName(last)) details.push("曜日による移動パターンの違いも考えられます。");
      details.push("通過数や気象の記録だけでは原因を断定できません。");
    }
    return { ...meta, label: comparison.explain ? "日付別の差と背景" : label,
      body: heading + details.join(""), table: { head: ["対象", first, last, "差"], rows } };
  }
  const [left, right] = slots ? slots.map(t => t + "時台") : forecast ? ["予測", "実測"] : [first, last];
  return {
    ...meta,
    body: rows.every(row => row[3] === "—") ? "両方の値がそろう地点がないため比較できません。" :
      "両方の値がそろう地点で差（" + right + " − " + left + "）を計算しました。",
    table: { head: ["対象", left, right, "差"], rows },
  };
}
