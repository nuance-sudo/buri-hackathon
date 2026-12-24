import { activeConditions } from "./corrections.js";

// Times are whole JST observation slots. Never use dates, durations, ranks or ages as clock values.
export type Time =
  | { kind: "inherit" }
  | { kind: "hour"; hour: number }
  | { kind: "range"; from: number; to: number }
  | { kind: "pair"; slots: [number, number] }
  | { kind: "ask"; question: string; from?: number; to?: number };

// Japanese clocks and month/day components both use small decimal numbers.
export function smallNumber(s: string) {
  if (/^\d+$/.test(s)) return Number(s);
  if (!/^(?:[〇一二三四五六七八九]|[一二三四五六七八九]?十[一二三四五六七八九]?)$/.test(s)) return NaN;
  const digits = "〇一二三四五六七八九";
  const [tens, ones] = s.split("十");
  if (ones === undefined) return digits.indexOf(tens);
  return (tens ? digits.indexOf(tens) : 1) * 10 + (ones ? digits.indexOf(ones) : 0);
}

// Observation starts at 5:00 JST for dates on or after 2024-04-01 (JST date, YYYY-MM-DD).
export function firstObservationHour(date: string): 0 | 5 {
  return date >= "2024-04-01" ? 5 : 0;
}

// A field-specific reset widens the time window to the observation day.
// It must not also match the generic "絞り込みを解除" attribute command.
const reset = /(?:だけ|のみ)?(?:(?:の|という)?(?:指定|絞り込み|条件|制限|方))?(?:だけ|のみ)?(?:を|は)?(?:もう)?(?:(?:解除|クリア|リセット)(?!しな|せず|したくな|しません)|なし|無し|外[しす](?!たくな|ません)|消して|に限るのはやめ(?!たくな))/;
export const clearTimeFilter = new RegExp(/(?:時間帯?|時刻)/.source + reset.source);

// 「女性だけという指定をリセット」 names the old label as part of the removal.
export const attributeReset = new RegExp(/(?:絞り込み|年代|年齢|性別|属性|女性|男性|女子|男子|\d+代)/.source + reset.source);
export function clearsAttribute(q: string) {
  return attributeReset.test(q.replace(clearTimeFilter, "")) ||
    /(?:年齢|年代|性別)(?:を問わず|に?関係なく)|男女(?:を)?合わせ|全年代|全属性/.test(q) ||
    (q.includes("全体") && !/(?:地図|市内|エリア|周辺|地区|時間帯)全体/.test(q));
}

// 「1日の合計」 spans the selected observation day. In 「6月1日の合計」
// and 「11日の合計」 the 1 belongs to a date, not a time window.
export const wholeDayFilter = /終日|全時間帯|(?<![\d月〇一二三四五六七八九十])(?:一日|1日(?:中|(?=\s*の?\s*(?:合計|総数|累計))))/;

const clock = /(?:(午前|午後|朝|夕方|夜)の?)?([\d〇一二三四五六七八九十]+)(時(?!間)|:00)(台)?/g;
const shiftClock = /([\d〇一二三四五六七八九十]+)時間(後|前|遅らせ|早め|進め)/;
// Locate the same clocks before replacing 正午 or expanding 12〜14時.
export const clocks = new RegExp(
  "(?:" + clock.source + "|正午|\\d+(?=[~〜−-]\\d+(?:時|:00)))(?:まで)?|" + shiftClock.source + "|[次前]の(?:1|一)?時間", "g",
);

export function readTime(text: string, current: number, pending?: string, first: 0 | 5 = 0): Time {
  const q = activeConditions(text.normalize("NFKC").replace(/(\d{1,2}\/\d{1,2})\s+(?=\d)/g, "$1の").replace(/\s/g, ""))
    .replace(/(?:\d{4}[-/])?\d{1,2}\/\d{1,2}|\d{4}-\d{1,2}-\d{1,2}/g, "日")
    .replace(/\s/g, "")
    .replaceAll("正午", "12時")
    .replace(/(?<![\d:])(\d+)(?=[~〜−-]\d+(?:時|:00))/g, "$1時");
  const ask = (question: string): Time => ({ kind: "ask", question });
  const outOfRange = () => ask(`観測時間は${first}時〜24時です。24時は終了時刻にのみ指定できます。`);
  if (/時半|時\d+分|\d+:(?!00(?!\d))\d+|時過ぎ|時前後|昼過ぎ|昼を.*過ぎ|昼すぎ|頃|ごろ|少し前|少し後/.test(q))
    return ask("1時間単位で集計します。何時台を見ますか？");
  const shift = q.match(shiftClock);
  const matches = [...q.matchAll(clock)];
  if (!matches.length) {
    if (shift || /[次前]の(?:1|一)?時間/.test(q)) {
      const hour = current + (shift ? smallNumber(shift[1]) * (/後|遅らせ|進め/.test(shift[2]) ? 1 : -1) : q.includes("次") ? 1 : -1);
      if (!Number.isInteger(hour)) return outOfRange();
      if (hour < 0 || hour > 23) return ask("日付をまたぐため、収録日と時刻を指定してください。");
      if (hour < first) return outOfRange();
      return { kind: "hour", hour };
    }
    if (wholeDayFilter.test(q) || clearTimeFilter.test(q)) return { kind: "range", from: first, to: 23 };
    if (/夕方|夜|午前|朝|昼|午後/.test(q)) return ask("何時台から何時台までを見ますか？");
    return { kind: "inherit" };
  }
  const values = matches.map((m, index) => {
    const n = smallNumber(m[2]);
    const prefix = m[1] || (index && n < 12 && matches[0][1]);
    if (!prefix) return n;
    if (prefix === "夕方" || prefix === "夜") {
      // Avoid interpreting e.g. 夜1時 as 13:00 or silently crossing midnight.
      const h = n < 12 ? n + 12 : n;
      return h < (prefix === "夜" ? 18 : 15) ? NaN : h;
    }
    return n > 12 ? NaN : n % 12 + (prefix === "午後" ? 12 : 0);
  });
  const [from, to] = values;
  const after = q.slice(matches[0].index! + matches[0][0].length);
  // 24:00 is allowed only as an end boundary (meaning through 23:xx).
  const endBoundary24 = (i: number) => values[i] === 24 && !matches[i][1] && !matches[i][4] &&
    (values.length === 1
      ? q.slice(matches[i].index! + matches[i][0].length).startsWith("まで")
      : i === 1 && /^(?:~|〜|から|−|-)/.test(after));
  if (!values.every((h, i) => Number.isInteger(h) && h >= 0 && (h <= 23 || endBoundary24(i)))) return outOfRange();
  if (values.some(h => h < first)) return outOfRange();
  // An end written as "まで" (without 台) or as ":00" excludes that hour.
  const exclusive = (i: number) => !matches[i][4] &&
    (matches[i][3] === ":00" || q.slice(matches[i].index! + matches[i][0].length).startsWith("まで"));
  const inclusiveEnd = (i: number) => values[i] === 24 ? 23 : values[i] - (exclusive(i) ? 1 : 0);
  if (values.length === 1 && shift && after.startsWith("から" + shift[0])) {
    const delta = smallNumber(shift[1]) * (/後|遅らせ|進め/.test(shift[2]) ? 1 : -1);
    const hour = from + delta;
    return Number.isInteger(hour) && hour >= first && hour <= 23 ? { kind: "hour", hour } : outOfRange();
  }
  if (values.length === 1) {
    // Only a bare reply can complete an outstanding boundary. A new request
    // such as "14時のグラフ" is independent of the unfinished interval.
    if (pending && matches[0].index === 0 && /^(?:まで|から)?(?:です|で)?[。!！]?$/.test(after)) {
      const prior = readTime(pending, current, undefined, first);
      if (prior.kind === "ask") {
        const start = prior.from ?? from;
        const end = prior.to ?? inclusiveEnd(0);
        if (end < first) return outOfRange();
        if ((prior.from !== undefined && !after.startsWith("から")) ||
            (prior.to !== undefined && !after.startsWith("まで"))) {
          if (end < start) return ask("同じ日の範囲で、開始と終了を指定してください。");
          return { kind: "range", from: start, to: end };
        }
      }
    }
    if (after.startsWith("まで")) {
      if (inclusiveEnd(0) < first) return outOfRange();
      return { kind: "ask", question: "何時台から集計しますか？", to: inclusiveEnd(0) };
    }
    if (/^(から|以降|〜|~)/.test(after))
      return { kind: "ask", question: "何時台まで集計しますか？", from };
    return { kind: "hour", hour: from };
  }
  if (/迷って|未定|決められな/.test(q)) return ask("どの時刻にしますか？");
  if (values.length !== 2) return ask("比較する時刻を2つに絞ってください。");
  if (/^(?:~|〜|から|−|-)/.test(after)) {
    const end = inclusiveEnd(1);
    if (end < from) return ask("同じ日の範囲で、開始と終了を指定してください。");
    return { kind: "range", from, to: end };
  }
  if (from !== to && /^(?:と|か|、|,|vs|・|より)/i.test(after) && !/合計|平均/.test(q))
    return { kind: "pair", slots: [from, to] };
  return ask("2つの時刻の差と、時間帯全体の集計のどちらですか？");
}
