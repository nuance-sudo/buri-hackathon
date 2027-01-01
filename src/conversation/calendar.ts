import { isIsoDate } from "../contracts/dates.js";
import { smallNumber, wholeDayFilter } from "./time.js";

export type Period = { date: string; forecast: boolean };

export interface Calendar {
  today: string;
  latest: string;
  observed: ReadonlySet<string>;
  predicted: ReadonlySet<string>;
}

export type Resolution = Period & {
  explicit: boolean;
  week: boolean;
  issue?: string;
  pairedForecast?: true;
  dates?: [string, string];
  previousActual?: string;
};

export function shiftDate(date: string, days: number): string {
  if (!isIsoDate(date)) throw new Error(`Invalid calendar date: ${date}`);
  const d = new Date(Date.parse(`${date}T00:00:00Z`));
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

type Entry = { y?: number; m?: number; d: number; rel?: number };

const monthOrDay = /(?:\d{1,2}|[〇一二三四五六七八九十]{1,3})/.source;
export const TOKEN = new RegExp(
  [
    "(?<![\\d-])(?<iy>\\d{4})-(?<im>\\d{1,2})-(?<id>\\d{1,2})(?!\\d)",
    `(?<jy>\\d{4})年\\s*(?<jm>${monthOrDay})月\\s*(?<jd>${monthOrDay})日`,
    "(?<![\\d/])(?<sy>\\d{4})/(?<sm>\\d{1,2})/(?<sd>\\d{1,2})(?![\\d/])",
    `(?<km>${monthOrDay})月\\s*(?<kd>${monthOrDay})日`,
    "(?<![\\d/.])(?<mm>\\d{1,2})/(?<md>\\d{1,2})(?![\\d/])",
    `(?<![\\d月])(?!${wholeDayFilter.source})(?<dd>\\d{1,2})日(?!中|あたり|当たり|間|分|ぶん|平均|前|後|ごと|毎|以上|以内|以下)`,
    "(?<rel>一昨日|おととい|昨日|今日|本日|今朝|明後日|あさって|明日|あした|あす)",
  ].join("|"),
  "g",
);

const REL: Record<string, number> = {
  一昨日: -2, おととい: -2, 昨日: -1, 今日: 0, 本日: 0, 今朝: 0,
  明日: 1, あした: 1, あす: 1, 明後日: 2, あさって: 2,
};

function extract(text: string): Entry[] {
  const out: Entry[] = [];
  for (const m of text.matchAll(TOKEN)) {
    const g = m.groups ?? {};
    const n = smallNumber;
    if (g.rel) out.push({ d: 0, rel: REL[g.rel] });
    else if (g.iy) out.push({ y: n(g.iy), m: n(g.im), d: n(g.id) });
    else if (g.jy) out.push({ y: n(g.jy), m: n(g.jm), d: n(g.jd) });
    else if (g.sy) out.push({ y: n(g.sy), m: n(g.sm), d: n(g.sd) });
    else if (g.km) out.push({ m: n(g.km), d: n(g.kd) });
    else if (g.mm) out.push({ m: n(g.mm), d: n(g.md) });
    else if (g.dd) out.push({ d: n(g.dd) });
  }
  return out;
}

const pad = (v: number, w: number) => String(v).padStart(w, "0");

function make(y: number, m: number, d: number): string | undefined {
  if (y < 1 || m < 1 || m > 12 || d < 1 || d > 31) return undefined;
  const iso = `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
  return isIsoDate(iso) ? iso : undefined;
}

type Spec = boolean | undefined;

function availability(date: string, spec: Spec, cal: Calendar): { period?: Period; issue?: string } {
  if (spec === true) {
    return cal.predicted.has(date)
      ? { period: { date, forecast: true } }
      : { issue: `${date} の予測は未発行です。別の日付か実測でよいか確認してください。` };
  }
  if (spec === false) {
    return cal.observed.has(date)
      ? { period: { date, forecast: false } }
      : { issue: `${date} の実測データがありません（欠測または未収録）。別の日付で確認してください。` };
  }
  if (cal.observed.has(date)) return { period: { date, forecast: false } };
  if (cal.predicted.has(date)) return { period: { date, forecast: true } };
  return { issue: `${date} はデータに収録されていません。別の日付で確認してください。` };
}

/** Raw ISO for an entry (relative to today / base year-month). */
function raw(e: Entry, base: Period, cal: Calendar, preferTodayYear = false): string | undefined {
  if (e.rel !== undefined) return shiftDate(cal.today, e.rel);
  const [by, bm] = base.date.split("-").map(Number) as [number, number];
  const y = e.y ?? (preferTodayYear && e.m !== undefined ? Number(cal.today.slice(0, 4)) : by);
  return make(y, e.m ?? bm, e.d);
}

function diffDays(a: string, b: string): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86400000);
}

export function recentWeekdays(date: string) {
  const dates: string[] = [];
  for (let day = date; dates.length < 5; day = shiftDate(day, -1)) {
    const weekday = new Date(day + "T00:00:00Z").getUTCDay();
    if (weekday > 0 && weekday < 6) dates.unshift(day);
  }
  return dates;
}

export function resolveDate(text: string, base: Period, calendar: Calendar): Resolution {
  const normalized = text.normalize("NFKC").replace(/[−‐–—]/g, "-")
    .replace(/前の週|(?<![\d一二三四五六七八九十])[一1]週間前/g, "前週");
  const comparison = /比較|比べ|対比|差|違い|乖離|ズレ|誤差/.test(normalized);
  // In a source switch the first source is being replaced. A comparison
  // actually needs both, and "実測と予測" alone still needs clarification.
  const cleaned = comparison ? normalized : normalized
    .replace(/(?:実測|実績)を見ている(?:けど|が)(?=[^。]*(?:予測|予想|予報))/, "")
    .replace(/(?:予測|予想|予報)を見ている(?:けど|が)(?=[^。]*(?:実測|実績))/, "")
    .replace(/(?:実測|実績)\s*から\s*(?=予測|予想|予報)/, "")
    .replace(/(?:予測|予想|予報)\s*から\s*(?=実測|実績)/, "");

  const forecastW = /予測|予想|予報|見込まれ|見込みの?(?:推移|グラフ|折れ線)/.test(cleaned);
  const actualW = /実測|実績|実際の通過/.test(cleaned);
  const spec: Spec = forecastW === actualW ? undefined : forecastW;
  const kindGiven = forecastW || actualW;

  const compare = /前週|先週|昨週/.test(cleaned) && /比較|比べ|対比|週比|基準|増加率|から|より|に対して|差|増減|増え|減っ|違い/.test(cleaned);
  let shift = 0;
  if (!compare) {
    if (/翌週|来週/.test(cleaned)) shift = 7;
    else if (/先週|前週|昨週/.test(cleaned)) shift = -7;
  }
  const latestW = /最新|直近(?!\s*[4四]\s*(?:回|週))/.test(cleaned) && spec !== true;

  const pairedW = forecastW && actualW && comparison;
  const fail = (issue: string, explicit = true): Resolution => ({
    ...base, explicit, week: compare, issue,
  });
  const ok = (p: Period, explicit: boolean, week = compare): Resolution => ({
    ...p, explicit, week, ...(pairedW ? { pairedForecast: true } : {}),
  });

  if (forecastW && actualW && !pairedW) return fail("実測か予測のどちらを表示しますか？");
  const entries = extract(cleaned);

  // Next-week comparison: the observed value 7 days after the anchor date.
  if (
    !forecastW && /翌週|来週/.test(cleaned) && !/前週|先週|昨週/.test(cleaned) &&
    /比較|比べ|対比|週比|差|増減|増え|減っ|違い/.test(cleaned)
  ) {
    if (entries.length > 1) return fail("複数の日付が指定されています。基準にする日付を1つ確認してください。");
    const anchor = entries.length === 1 ? raw(entries[0]!, base, calendar, true) : base.date;
    if (!anchor) return fail("存在しない日付が指定されています。日付を確認してください。");
    const r = availability(shiftDate(anchor, 7), false, calendar);
    return r.period ? ok(r.period, true, true) : fail(r.issue!);
  }

  // Bare weekday: the latest such weekday on or before the base date.
  const wd = cleaned.match(/([日月火水木金土])曜/);
  if (
    wd && entries.length === 0 && !compare && !/翌週|来週/.test(cleaned) &&
    !/平均|毎|普段|いつも|通常|曜日別|曜日ごと|傾向|直近\s*\d+\s*(?:回|週)|直近\s*[四]\s*(?:回|週)/.test(cleaned)
  ) {
    const dow = new Date(`${base.date}T00:00:00Z`).getUTCDay();
    let date = shiftDate(base.date, -((dow - "日月火水木金土".indexOf(wd[1]!) + 7) % 7));
    if (/先週|前週|昨週/.test(cleaned)) date = shiftDate(date, -7);
    const r = availability(date, spec, calendar);
    return r.period ? ok(r.period, true) : fail(r.issue!);
  }

  if (entries.length === 0) {
    if (latestW && !forecastW) {
      return ok({ date: calendar.latest, forecast: false }, true);
    }
    if (shift !== 0) {
      const date = shiftDate(base.date, shift);
      const r = availability(date, spec ?? base.forecast, calendar);
      return r.period ? ok(r.period, true) : fail(r.issue!);
    }
    if (forecastW && !actualW) {
      const r = availability(cleaned !== normalized ? base.date : calendar.today, true, calendar);
      return r.period ? ok(r.period, true) : fail(r.issue!);
    }
    if (actualW && !forecastW) {
      const r = availability(base.date, false, calendar);
      return r.period ? ok(r.period, true) : fail(r.issue!);
    }
    return ok(base, kindGiven || /今週/.test(cleaned));
  }

  if (entries.length > 2) {
    return fail("複数の日付が指定されています。基準にする日付を1つ確認してください。");
  }

  // Resolve "12月18日と19日" against December even when the map is in another month.
  const raws = entries.map((e, i) => {
    if (i === 1 && e.m === undefined && e.rel === undefined) {
      const first = raw(entries[0]!, base, calendar, true);
      if (first) return raw(e, { ...base, date: first }, calendar, true);
    }
    return raw(e, base, calendar, true);
  });
  const single = entries.length === 1 ? entries[0]! : undefined;
  const leapFallback = single !== undefined && single.y === undefined && single.rel === undefined &&
    single.m !== undefined && single.m === 2 && single.d === 29;
  if (raws.some((r) => r === undefined) && !leapFallback) {
    return fail("存在しない日付が指定されています。日付を確認してください。");
  }

  if (entries.length === 2) {
    let [a, b] = raws as [string, string];
    let gap = Math.abs(diffDays(a, b));
    if (gap !== 7) {
      // Year-crossing without explicit years: try nudging a year-less entry by ±1 year.
      const [ea, eb] = entries as [Entry, Entry];
      const candidates: [string, string][] = [];
      if (eb.y === undefined && eb.rel === undefined) {
        for (const delta of [1, -1]) {
          const bYear = Number(b.slice(0, 4)) + delta;
          const alt = make(bYear, Number(b.slice(5, 7)), Number(b.slice(8, 10)));
          if (alt && Math.abs(diffDays(a, alt)) === 7) { candidates.push([a, alt]); break; }
        }
      }
      if (ea.y === undefined && ea.rel === undefined) {
        for (const delta of [1, -1]) {
          const aYear = Number(a.slice(0, 4)) + delta;
          const alt = make(aYear, Number(a.slice(5, 7)), Number(a.slice(8, 10)));
          if (alt && Math.abs(diffDays(alt, b)) === 7) { candidates.push([alt, b]); break; }
        }
      }
      if (candidates.length > 0) {
        const pick =
          candidates.find(([x, y]) => {
            const [early, late] = x < y ? [x, y] : [y, x];
            return calendar.observed.has(early) && availability(late, spec, calendar).period !== undefined;
          }) ??
          candidates.find(([x, y]) => calendar.observed.has(x < y ? x : y)) ??
          candidates[0]!;
        [a, b] = pick;
        gap = 7;
      }
    }
    if (gap !== 7) {
      if (!comparison && !/増減|何%|何パーセント|何件(?:増|減)/.test(cleaned))
        return fail("複数の日付が指定されています。基準にする日付を1つ確認してください。");
      if (!gap || forecastW || !calendar.observed.has(a) || !calendar.observed.has(b))
        return fail("比較するには、実測のある異なる2日を指定してください。");
      const dates: [string, string] = a < b ? [a, b] : [b, a];
      return { ...ok({ date: dates[1], forecast: false }, true, false), dates };
    }
    const [early, late] = a < b ? [a, b] : [b, a];
    if (spec === true || !calendar.observed.has(early))
      return fail("比較元には前週の実測が必要です。予測だけの2日間は比較できません。");
    const r = availability(late, spec, calendar);
    return r.period ? ok(r.period, true, true) : fail(r.issue!);
  }

  // Single date.
  const e = entries[0]!;
  const date = raws[0];
  const r: { period?: Period; issue?: string } = date
    ? availability(date, spec, calendar)
    : { issue: "存在しない日付が指定されています。日付を確認してください。" };
  if (!r.period) {
    if (e.y === undefined && e.rel === undefined && e.m !== undefined && !forecastW && !compare && !comparison) {
      const prevYear = Number(calendar.today.slice(0, 4)) - 1;
      const prevDate = make(prevYear, e.m, e.d);
      if (prevDate && calendar.observed.has(prevDate)) {
        return { ...fail(`${prevYear}年${e.m}月${e.d}日の実測を表示しますか？`), previousActual: prevDate };
      }
    }
    return fail(r.issue!);
  }
  return ok(r.period, true);
}

// Event schedules can extend beyond both the measured and predicted windows.
export function scheduleDates(text: string, base: Period, calendar: Calendar) {
  return extract(text.normalize("NFKC")).map(entry => raw(entry, base, calendar));
}
