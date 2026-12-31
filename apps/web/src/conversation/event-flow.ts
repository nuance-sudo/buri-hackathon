import type { Location } from "../../../../src/contracts/models.js";
import { isIsoDate } from "../../../../src/contracts/dates.js";
import { scheduleDates, shiftDate } from "../../../../src/conversation/calendar.js";
import { aggregateHours, compareValues } from "../../../../src/conversation/operations.js";
import { clearsAttribute, firstObservationHour, smallNumber } from "../../../../src/conversation/time.js";
import { incompletePhrase, placeGroups } from "./assist-draft.js";
import { assistTime } from "./assist-time.js";
import { activeTerms } from "./edits.js";

export type Flow = {
  event: string;
  reference?:string;
  eventDays: string[];
  eventEnd?: string;
  days: string[];
  comparison: "week" | "fixed" | null;
  compare: string | null;
  places: string[];
  from: number;
  to: number;
  age: number | null;
  peak: number | null;
  kind: "ask" | "show" | "peak" | "cause" | "unique" | "purpose" | "missingCompare";
  previousDifference: number | null;
};

type Observe = (day: string, id: string, hour: number, age: number | null) => number | null;
type Event = { name: string; dates: string[]; end?: string };
type Click = { date: string; id: string; week: boolean };

export function total(s: Flow, day: string, id: string, observe: Observe) {
  return aggregateHours(s.from, s.to, "sum", hour => observe(day, id, hour, s.age));
}

function peakHour(s: Flow, observe: Observe) {
  let best: number | null = null;
  let maximum = -Infinity;
  for (let hour = s.from; hour <= s.to; hour++) {
    const value = observe(s.days[0], s.places[0], hour, s.age);
    if (value == null || !Number.isFinite(value)) return null;
    if (value > maximum) {
      best = hour;
      maximum = value;
    } else if (value === maximum) {
      best = null;
    }
  }
  return best;
}

// Ordinals refer to the published schedule, including non-consecutive dates.
function dateChoices(q: string, eventDays: string[], anchor: string, eventEnd?: string) {
  const ordinal = /初日|最終日|([\d一二三四五六七八九十]+)日目/g;
  const order = [...q.matchAll(ordinal)].map(match => {
    if (match[0] === "初日") return eventDays[0];
    if (match[0] === "最終日") return eventEnd ?? eventDays.at(-1);
    const index = smallNumber(match[1]) - 1;
    if (!eventEnd) return eventDays[index];
    const span = (Date.parse(eventEnd) - Date.parse(eventDays[0])) / 86400000;
    return Number.isInteger(index) && index >= 0 && index <= span ? shiftDate(eventDays[0], index) : undefined;
  });
  const calendar = { today: anchor, latest: anchor, observed: new Set<string>(), predicted: new Set<string>() };
  const text = q.replace(ordinal, "");
  let dates = scheduleDates(text, { date: anchor, forecast: false }, calendar);
  // A month/day without a year can cross New Year within a continuous event.
  if (eventEnd && dates.length === 1 && dates[0] && (dates[0] < eventDays[0] || dates[0] > eventEnd)) {
    const opposite = anchor.slice(0, 4) === eventEnd.slice(0, 4) ? eventDays[0] : eventEnd;
    dates = scheduleDates(text, { date: opposite, forecast: false }, calendar);
  }
  const all = /全日程|日別|日ごと|([\d一二三四五六七八九十]+)日間/.exec(q);
  if (all) {
    const days = [...eventDays];
    if (eventEnd) {
      while (days.at(-1)! < eventEnd && days.length < 7) days.push(shiftDate(days.at(-1)!, 1));
      if (days.at(-1)! !== eventEnd) return;
    }
    if (order.length || dates.length || (all[1] && smallNumber(all[1]) !== days.length)) return;
    return days;
  }
  if (dates.length && order.length) return;
  const choices = dates.length ? dates : order;
  if (!choices.every(isIsoDate) || new Set(choices).size !== choices.length) return;
  return choices;
}

function explanation(q: string): Flow["kind"] | undefined {
  if (/重複|実人数|ユニーク/.test(q)) return "unique";
  if (/来場|参加者|(?:祭り|まつり|イベント)に来/.test(q)) return "purpose";
  if (/影響|原因|要因|理由|なぜ|どうして/.test(q)) return "cause";
}

function attribute(q: string, current: number | null) {
  const reset = clearsAttribute(q) || /(?:年代|年齢|属性)(?:は|を)?(?:全部|すべて|全て)/.test(q);
  const ages = [...q.matchAll(/(?<!\d)([0-7])0代|70歳以上|男性|女性/g)];
  if (reset) return ages.length ? undefined : null;
  if (ages.length > 1) return;
  if (ages.length === 1) {
    const [label, decade] = ages[0];
    return decade ? Number(decade) : label === "男性" ? 8 : label === "女性" ? 9 : 7;
  }
  if (/若者|若年|高齢|シニア|年代|年齢|学生|\d代|\d歳|性別/.test(q)) return;
  return current;
}

// The caller can run the same transition again after fetching measurements.
// No input state, candidate list, or measurement is mutated.
export function reduceFlow(prev: Flow | undefined, text: string, event: Event | undefined,
  sites: Location[], observe: Observe, click?: Click): Flow | undefined {
  if (!event && (!prev || click)) return;
  const q = click ? "" : activeTerms(text.normalize("NFKC").trim());
  if (!click && (!q || incompletePhrase(q))) return;
  const relative = /^(前日|翌日)(?:に(?:して|変更(?:して)?)?)?[？?。]?$/.exec(q);
  if (/前日|翌日/.test(q) && (!relative || event || prev?.days.length !== 1)) return;
  const name = event?.name ?? prev!.event;
  const eventDays = [...new Set(event?.dates ?? prev!.eventDays)].sort();
  if (!name || !eventDays.length || !eventDays.every(isIsoDate)) return;
  // A card represents a continuous period. Keep its bounds without enumerating
  // long exhibitions or turning every day into a candidate button.
  let eventEnd = event ? event.end : prev?.eventEnd;
  if (eventEnd && (!isIsoDate(eventEnd) || eventEnd < eventDays[0])) return;
  // Short cards and named questions share the same explicit schedule.
  if (eventEnd && eventDays.length === 1 && eventEnd <= shiftDate(eventDays[0], 6)) {
    while (eventDays.at(-1)! < eventEnd) eventDays.push(shiftDate(eventDays.at(-1)!, 1));
    eventEnd = undefined;
  }
  const sameEvent = prev?.event === name && prev.eventDays.join() === eventDays.join() &&
    prev.eventEnd === eventEnd;
  const reason = explanation(q);
  if (reason) return prev && sameEvent && prev.kind !== "ask" ? { ...prev, kind: reason } : undefined;
  if (/今日|本日|昨日|明日|今週|来週|翌週|予測|予報|ランキング|売上|来店|乗車|移動|平均|割合|増加率|減少率|何倍|何割|%/.test(q)) return;

  const inherit = !click && prev && (!event || /同じ条件|そのまま|引き継/.test(q));
  const prior = inherit ? prev : undefined;
  const anchor = sameEvent && prior?.days[0] ? prior.days[0] : eventDays[0];
  const s: Flow = {
    event: name, eventDays, eventEnd, days: sameEvent && prior ? [...prior.days] : [],
    places: prior ? [...prior.places] : [], from: prior?.from ?? firstObservationHour(anchor),
    to: prior?.to ?? 23, age: prior?.age ?? null, peak: sameEvent ? prior?.peak ?? null : null,
    comparison: prior?.comparison === "week" ? "week" : sameEvent ? prior?.comparison ?? null : null,
    compare: sameEvent ? prior?.compare ?? null : null, kind: "show", previousDifference: null,
  };
  const dates = click ? [click.date] : relative ? [shiftDate(anchor, relative[1] === "前日" ? -1 : 1)]
    : dateChoices(q, eventDays, anchor, eventEnd);
  if (!dates) return;
  const week = click?.week || /前の週|前週|先週|昨週|[一1]週間前/.test(q);
  const compare = /比較|比べ|どっち|どちら|対比|差|vs/i.test(q);
  const clear = /比較(?:を|は)?(?:やめ|解除|なし|外し)|当日(?:の分)?だけ/.test(q);
  if (clear) {
    s.comparison = null;
    s.places = s.places.slice(0, 1);
  }
  if (dates.length === 2 && compare && !week && !clear) {
    s.days = [dates[1]];
    s.comparison = "fixed";
    s.compare = dates[0];
  } else if (dates.length === 1 && compare && !week && !clear && s.days.length === 1 &&
      !/初日|最終日|日目|で比べ/.test(q)) {
    s.comparison = "fixed";
    s.compare = dates[0];
  } else if (dates.length) {
    s.days = dates;
  } else if (!s.days.length && eventDays.length === 1) {
    s.days = [...eventDays];
  }
  if (week && !clear) s.comparison = "week";
  const weekday = q.match(/([日月火水木金土])曜/);
  if (weekday && (!week || s.days.length !== 1 ||
      new Date(s.days[0] + "T00:00:00Z").getUTCDay() !== "日月火水木金土".indexOf(weekday[1]))) return;
  if (s.comparison === "week") s.compare = s.days.length === 1 ? shiftDate(s.days[0], -7) : null;
  if (!s.comparison) s.compare = null;

  const groups = click ? [] : placeGroups(q, sites);
  if (groups.some(group => group.length !== 1) || groups.length > 2) return;
  if (click && !sites.some(site => site.locationId === click.id)) return;
  const ids = click ? [click.id] : groups.map(group => group[0].locationId);
  if (ids.length === 1 && !s.comparison && !clear && s.places.length === 1 &&
      /と(?:どっち|どちら|比べ|比較)|どっち|どちら/.test(q)) {
    s.places = [...s.places, ...ids];
  } else if (ids.length) {
    s.places = ids;
  }
  if (!s.places.length || new Set(s.places).size !== s.places.length) return;

  // The suffix of 最終日 is not a request for the full observation window.
  const day = s.days[0] ?? eventDays[0];
  const time = assistTime(q.replace(/最終日/g, ""), day, s.from).parsed;
  if (time.kind === "ask" || time.kind === "pair") return;
  if (sameEvent && prior?.places.join()===s.places.join()) s.reference=prior.reference;
  const reference = /その時間|その時刻|ピークの時間/.test(q);
  if (reference && s.peak != null) {
    if (time.kind !== "inherit") return;
    s.from = s.to = s.peak;
  } else if (time.kind === "hour") {
    s.from = s.to = time.hour;
  } else if (time.kind === "range") {
    s.from = time.from;
    s.to = time.to;
  } else if (reference && !prior) return;
  if (s.days.some(d => s.from < firstObservationHour(d))) return;
  // Resolve the reference against the previous result before invalidating it.
  s.peak = null;
  const age = attribute(q, s.age);
  if (age === undefined) return;
  s.age = age;
  const peak = !reference && /ピーク|最多|一番多い時間|何時(?!台)|いつ.*人通り.*多/.test(q);
  if (!click && !dates.length && !ids.length && !week && !clear && !peak && !reference &&
      time.kind === "inherit" && age === prior?.age) return;
  if (event && !click && !dates.length && !week && !peak && !compare && time.kind === "inherit" &&
      !/人通り|通行|通過|何人|何件|どのくらい|どれくらい/.test(q)) return;
  if (!s.days.length) return { ...s, kind: "ask" };
  if (s.days.some(d => eventEnd ? d < eventDays[0] || d > eventEnd : !eventDays.includes(d))) return;
  if (s.comparison && (!s.compare || s.days.length !== 1 || s.places.length !== 1 || s.compare === day)) return;
  if (compare && !s.comparison && s.places.length !== 2 && !clear) return;
  if (s.places.length === 2 && s.days.length !== 1) return;

  if (peak) {
    if (s.days.length !== 1 || s.places.length !== 1 || s.compare) return;
    s.peak = peakHour(s, observe);
    s.kind = "peak";
  }
  if (s.compare && total(s, s.compare, s.places[0], observe) == null) s.kind = "missingCompare";
  if (prior && s.places.length === 2 && s.places.join() === prior.places.join() &&
      s.days.join() === prior.days.join() && s.age === prior.age) {
    const [a, b] = prior.places.map(id => total(prior, day, id, observe));
    s.previousDifference = compareValues(b, a).difference;
  }
  return s;
}
