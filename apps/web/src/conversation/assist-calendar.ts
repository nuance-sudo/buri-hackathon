import { resolveDate, shiftDate, TOKEN, type Calendar, type Period } from "../../../../src/conversation/calendar.js";
import { smallNumber } from "../../../../src/conversation/time.js";
import { eventSelection, namedEvents, previousWeek } from "../event-history.js";
import { observationWindow, type SharedSelection } from "./selection-state.js";

export const maxDays = 7;

export function selectedDays(p: SharedSelection) {
  return (!p.forecast || p.date === p.assistForecastDate) && p.assistDates?.includes(p.date) ? p.assistDates : [p.date];
}

export function onDay(p: SharedSelection, date: string, dates: string[], forecast = false, name = p.assistEvent): SharedSelection {
  const assistEvent = !forecast && name && eventSelection(dates,name) ? name : undefined;
  return { ...p, ...observationWindow(p,date), date, forecast, assistForecastDate:undefined, assistEvent, assistDates: dates.length > 1 || assistEvent ? dates : undefined };
}

export function comparisonDay(p: SharedSelection, date: string) {
  return { ...p, ...observationWindow(p,date), date, forecast:date === p.assistForecastDate };
}

export function validateDays(dates: string[], calendar: Calendar) {
  if (dates.length > maxDays) return "一度に選べるのは7日までです。";
  const missing = dates.find(d => !calendar.observed.has(d));
  if (missing) return missing + " の実測がありません。複数日は実測のある日を選んでください。";
}

// Inclusive day ranges use the same limits as typed date lists.
export function dateRange(start:string,end:string,calendar:Calendar) {
  const days:string[] = [];
  if (end < start) return {days,issue:"終了日は開始日以降を選んでください。"};
  for (let d=start; d<=end; d=shiftDate(d,1)) {
    if (days.length===maxDays) return {days:[],issue:"期間は7日以内にしてください。"};
    days.push(d);
  }
  return {days,issue:validateDays(days,calendar)};
}

// Only a pair of calendar dates shares a year. Leave relative dates and
// standalone month/day requests to the normal current-year confirmation flow.
function pairedDates(tokens: RegExpMatchArray[], displayed: string) {
  const original = tokens.map(t => t[0]);
  if (tokens.length !== 2 || tokens.some(t => t.groups?.rel)) return original;
  const parts = tokens.map(({groups:g = {}}) => ({
    year: g.iy ?? g.jy ?? g.sy,
    month: g.im ?? g.jm ?? g.sm ?? g.km ?? g.mm,
    day: g.kd ?? g.md,
  }));
  const [a,b] = parts;
  if ((!a.year || !b.year) && a.month && b.month &&
      Math.abs(smallNumber(a.month) - smallNumber(b.month)) === 11) return undefined;
  const year = a.year ?? b.year ?? displayed.slice(0,4);
  return parts.map((p,i) => p.month && p.day
    ? year + "年" + p.month + "月" + p.day + "日" : original[i]);
}

// Keep the dialogue resolver's week comparison semantics out of the live filter.
export function assistPeriod(text: string, base: Period & Pick<SharedSelection,"assistDates"|"assistEvent">, calendar: Calendar) {
  const {matches,candidates} = namedEvents(text,calendar.today);
  const tokens = [...text.matchAll(TOKEN)];
  const weekly = /前週|前の週|先週/.test(text) && /比較|比べ|くらべ|差|増減|より|対比/.test(text);
  const priorEvent = weekly && !matches.length && !base.forecast && base.assistEvent && base.assistDates?.includes(base.date) && !tokens.length
    ? eventSelection(base.assistDates,base.assistEvent) : undefined;
  if (matches.length || priorEvent) {
    const event = priorEvent?.event ?? candidates.sort((a,b)=>b.dates[0].localeCompare(a.dates[0]))[0];
    const ambiguous = new Set(candidates.map(e=>e.name)).size>1 ||
      candidates.filter(e=>e.dates[0].slice(0,4)===event?.dates[0].slice(0,4)).length>1;
    const days = !event ? [] : weekly ? [...previousWeek(event),...event.dates] : event.dates;
    const issue = !event ? "指定した年の開催日程が未登録です。" :
      ambiguous ? "開催回をカレンダーで選んでください。" :
      /予測|予想|予報/.test(text) ? "イベント期間の比較は実測のみです。" :
      validateDays(days,calendar);
    return {date:event?.dates[0] ?? base.date, forecast:false, explicit:true, hasDate:true,
      eventPeriod:event?.name, ...(weekly ? {comparePrior:true} : {}), issue, days:issue ? undefined : days};
  }
  // The comparison is anchored to the displayed day, not the system clock.
  if (/前日(?:比|と(?:の)?(?:比較|比べ|くらべ|差|違い|どう)|より|からの増減)|前日[をも]?(?:比較|比べ|くらべ)|(?:比較|比べ).*前日/.test(text)) {
    const anchor = resolveDate(text.replace(/前日/g,""), base, calendar);
    const days = [shiftDate(anchor.date,-1),anchor.date];
    const issue = (anchor.previousActual
      ? "今年の実測がありません。年を含めて実測日を指定してください。"
      : anchor.issue) || (anchor.forecast ? "前日との比較は実測のみです。"
      : tokens.length > 1 || /翌日/.test(text) ? "前日と比べる日を1日選んでください。"
      : validateDays(days,calendar));
    return {...anchor, previousActual:undefined, explicit:true, hasDate:true, comparePrior:true, issue, days:issue ? undefined : days};
  }
  const relative = text.match(/前日|翌日/);
  const query = !tokens.length && relative ? text.replace(relative[0],shiftDate(base.date,relative[0] === "前日" ? -1 : 1)) : text;
  // 実測 here qualifies the previous week, not the selected day.
  const anchorQuery = query.replace(/(前週|先週|昨週)の実測(?=と(?:の)?(?:比較|比べ|差|違い|増減))/g,"$1");
  const single = resolveDate(anchorQuery,base,calendar);
  // A source switch ("実測" / "予測") is also explicit to resolveDate.
  const hasDate = tokens.length > 0 || !!relative ||
    (single.explicit && /曜|先週|前週|昨週|来週|翌週|最新|直近/.test(text));
  const fail = (issue: string) => ({ ...base, explicit:true, hasDate, issue, multipleDates:true, days:undefined });
  // Limit local comparisons to simple count requests. Reasons, rankings and
  // analysis follow-ups must still pass through the answerability check.
  const q = anchorQuery.replace(/\s/g,"");
  const simpleWeek = /(?:先週|前週|昨週)(?:と(?:の)?(?:比較|比べ|差|違い|増減)|比)(?:は|を教えて|して|て)?[?？。]*$/.test(q)
    && !/理由|原因|なぜ|どうして|要因|影響|ランキング|順位|上位|どこ|何時|いつ|ピーク|一番|1番|最[大小多]|増加率|減少率|何割|何倍|何%|普段|平均|売上/.test(q);
  if (tokens.length < 2 && single.week && simpleWeek && !base.assistEvent) {
    const days = [shiftDate(single.date,-7),single.date];
    const issue = single.issue || (single.pairedForecast ? "比較する基準日を1つ選んでください。"
      : single.forecast && !calendar.predicted.has(single.date) ? "この日の予測がありません。"
      : single.forecast && !calendar.observed.has(days[0]) ? days[0]+" の実測がないため前週と比較できません。"
      : single.forecast ? undefined : validateDays(days,calendar));
    return {...single, explicit:true, hasDate:true, comparePrior:true, issue, days:issue ? undefined : days};
  }
  if (tokens.length < 2) {
    const issue = single.issue || (single.pairedForecast || single.week ? "比較する実測日を指定してください。" : undefined);
    // A valid prior-week comparison needs another operation. Keep real date errors local.
    const weeklyComparison = single.week && !single.issue && !single.pairedForecast && !single.forecast;
    return { ...single, hasDate, issue, weeklyComparison, days:undefined };
  }
  if (/予測|予想|予報/.test(text)) return fail("複数日の比較は実測のみです。");
  const dates = pairedDates(tokens,base.date);
  if (!dates) return fail("年をまたぐ場合は、両方の日付に年を指定してください。");
  const days: string[] = [];
  let prior = base.date;
  let end = 0;
  for (const [i,token] of tokens.entries()) {
    const next = resolveDate(dates[i], {date:prior,forecast:false}, calendar);
    if (next.issue) return fail(next.previousActual
      ? "今年の実測がありません。複数日は年を含めて実測のある日を選んでください。"
      : next.issue);
    if (days.length && /から|[~〜−–—-]/.test(text.slice(end,token.index))) {
      if (next.date < prior) return fail("期間の終了日は開始日以降を選んでください。");
      for (let d = shiftDate(prior,1); d < next.date; d = shiftDate(d,1)) {
        if (days.length >= maxDays) return fail("期間は7日以内にしてください。");
        days.push(d);
      }
    }
    days.push(next.date);
    prior = next.date;
    end = token.index! + token[0].length;
  }
  const unique = [...new Set(days)].sort();
  const issue = validateDays(unique,calendar);
  return { date:days[0], forecast:false, explicit:true, hasDate, issue, days:unique };
}
