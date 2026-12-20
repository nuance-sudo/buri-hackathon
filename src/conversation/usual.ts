import { comparisonDates } from "../passages/attributes.js";

export type UsualMetric = "sum" | "mean" | "hour";

export interface UsualComparison {
  now: number | null;
  before: number | null;
  validDays: number;
  percent: number | null;
  days: { date: string; value: number | null }[];
}

// Hours from..to are inclusive. A day is valid only when every hour is a finite number (zero is valid).
export function compareUsual(
  date: string, from: number, to: number, metric: UsualMetric,
  read: (date: string, hour: number) => number | null,
): UsualComparison {
  const hours = to - from + 1;
  const valueOf = (day: string): number | null => {
    if (!Number.isInteger(from) || !Number.isInteger(to) || hours < 1) return null;
    let total = 0;
    for (let hour = from; hour <= to; hour++) {
      const count = read(day, hour);
      if (count == null || !Number.isFinite(count)) return null;
      total += count;
    }
    return metric === "mean" ? total / hours : total;
  };

  const now = valueOf(date);
  const days = comparisonDates(date).map(day => ({ date: day, value: valueOf(day) }));
  const valid = days.flatMap(day => day.value === null ? [] : [day.value]);
  const before = valid.length === 0 ? null : valid.reduce((a, b) => a + b, 0) / valid.length;
  const percent = now === null || before === null || before === 0 ? null : (now - before) / before * 100;
  return { now, before, validDays: valid.length, percent, days };
}

export function weekday(date: string) {
  return "日月火水木金土"[new Date(date + "T00:00:00Z").getUTCDay()] + "曜";
}

const perHour = /(?:1|一)時間(?:あたり|当たり|平均|の平均)|時間平均|毎時/;
const total = /合計|総数|累計/;
export function asksUsual(q: string, following: boolean) {
  if (/普段|ふだん|いつもの|通常の[日月火水木金土]曜|(?:直近|過去|直前)[4四](?:回|週)/.test(q)) return true;
  if (!following || /当日|先週|前週|昨週|グラフ|予測|最新/.test(q)) return false;
  return /^(?:それを|では|じゃあ)?(?:合計|総数|[1一]時間あたり|[1一]時間当たり|時間平均|何%|増減率|同じ条件)/.test(q) ||
    /^(?:では|じゃあ)?(?:午前|午後)?(?:\d+時台?|\d+代|全体|男性|女性)(?:だけ|にして|は|も|で)?[?。]*$/.test(q);
}

// "平均" in a usual-day question applies across days. The unit within each day
// comes from an explicit request, the preceding interval, or a clarification.
export function usualMetric(q: string, inherited?: "sum" | "mean"): "sum" | "mean" | undefined {
  if (perHour.test(q)) return "mean";
  if (total.test(q)) return "sum";
  return inherited ?? (q.includes("平均") ? undefined : "sum");
}
