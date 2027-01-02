import { afterWorkPeak } from "../../../../src/conversation/assist-analysis.js";
import type { Layout } from "../../../../src/conversation/assist-b.js";
import type { Location } from "../../../../src/contracts/models.js";
import { cameraNames, type Card } from "../../../../src/conversation/assist.js";
import type { Calendar } from "../../../../src/conversation/calendar.js";
import { clearsAttribute, firstObservationHour } from "../../../../src/conversation/time.js";
import { assistTime } from "./assist-time.js";
import { aliases } from "./place-aliases.js";
import { activeTerms } from "./edits.js";
import { limitations } from "./read-tools.js";
import { assistPeriod, selectedDays } from "./assist-calendar.js";
import { observationWindow, type SharedSelection } from "./selection-state.js";

export const nameOf = (p: Location) => cameraNames[Number(p.locationId) - 1] ?? p.displayName;
const normalize = (q: string) => q.normalize("NFKC").toLowerCase().replace(/\s/g, "")
  .replace(/[ぁ-ん]/g, c => String.fromCharCode(c.charCodeAt(0) + 96));

// Keep all cameras for broad names. Longest wins only on overlapping spans.
const regions: [string, string[]][] = [
  ["北口|富山駅北口|富山駅の北側|富山駅北側|駅の北側|駅北|駅の北|駅北側|北側|富山駅北|富山駅の北口|駅前の北口", ["04","03","05"]],
  ["南口|富山駅南口|富山駅の南側|駅の南側|駅南", ["09","10","08"]],
  ["富山駅|駅前|富山駅前|とやまえき", ["09","04","07","06","10","03","05","08"]],
  ["総曲輪|そうがわ|総曲", ["17","16","19","18"]],
];
export function placeGroups(text: string, sites: Location[]) {
  const q = normalize(text);
  const hits: { at: number; end: number; ids: string[] }[] = [];
  function add(words: string, ids: string[]) {
    for (const word of words.split("|")) {
      const key = normalize(word);
      if (!key) continue;
      const at = q.indexOf(key);
      if (at >= 0) hits.push({ at, end: at + key.length, ids });
    }
  }
  for (const [words, ids] of regions) add(words, ids);
  for (const site of sites) {
    const i = +site.locationId - 1;
    const label = nameOf(site);
    add([label, site.displayName, aliases[i], i >= 2 && i <= 4 ? "富山駅" + label : ""].join("|"), [site.locationId]);
  }
  const matches: typeof hits = [];
  for (const h of hits.sort((a,b) => (b.end - b.at) - (a.end - a.at))) {
    if (!matches.some(m => m.at < h.end && h.at < m.end)) matches.push(h);
  }
  return matches.sort((a,b) => a.at - b.at).map(h => h.ids.flatMap(id => sites.filter(s => s.locationId === id)));
}

// Check what would be lost by applying this draft. Use the original time and
// comparison scope, before the date default or a one-site peak can replace them.
function reviewInput(text: string, card: Card, pair: boolean, multiple: boolean, week: boolean, inheritedTime: boolean) {
  const q = text.replace(/\s/g, "");
  const sales = /売り?上げ?|売れ(?:た|て|行き|筋)|販売数|客単価|購入者/.test(q);
  const visits = /来店|入店|(?:店|店舗|お店|店内)(?:に|へ)入(?:っ|る|り)/.test(q);
  if (sales || visits) return "unsupported";
  const extreme = /最[大小]|一番|いちばん|もっとも|最も|ピーク/.test(q);
  const asksWhen = /何時|いつ|どの時間|ピーク/.test(q) || (extreme && /時刻|時間帯|時間枠/.test(q));
  const contrast = /差|開き|開いた|離れ|近[いか]|拮抗|同じくらい|逆転/.test(q);
  const crossSite = pair && asksWhen && (contrast || /どっち|どちら|両方|それぞれ|各地点|2[かカヶ箇]所|2地点/.test(q));
  const crossDay = multiple && (card === "peak" || card === "rank" || (extreme && /何日|どの日|日付|日と|日[はが]|時刻|時間帯/.test(q)));
  if (week || crossDay || crossSite || afterWorkPeak(q) || /何(?:割|倍|%|パーセント)|増加率|減少率/.test(q) ||
      /なぜ|どうして|理由|原因|要因|影響|おすすめ|お勧め|出店するなら/.test(q)) return "analysis";
  if (inheritedTime && /(?:退勤|出勤|帰宅|通学|下校|終業|開店|閉店|放課後|ランチ|ラッシュ|(?:仕事|学校|勤務)(?:の|が)?(?:終わ[っりる]|済[みん]|上がり|帰り|後)|(?:会社|学校)帰り|帰り(?:がけ|際)|晩ご飯|晩ごはん)/.test(q))
    return "time";
}

export function incompletePhrase(q: string) {
  return !/(?:にする|に変える|で見る)と$/.test(q) &&
    /(?:[と、,~〜/-]|から|に|(?<!ま)で|を|へ|(?<!ある|いる|多い|少ない|混む)の|\d+月|\d+月\d+|[a-zA-Z])$/.test(q);
}

// A place superlative sets the scope before a date-only edit can reuse a pair.
export function isPlaceRanking(text: string) {
  const q = activeTerms(text.normalize("NFKC")).replace(/\s/g, "");
  return /ランキング|多い場所|多いところ|多い順|上位|どこが|どこに/.test(q) ||
    /(?:一番|1番|いちばん|最も|もっとも)(?:(?:人|人通り|通過数|人出)[がのは]?)?多(?:い|かった)(?:地点|場所|ところ)/.test(q);
}

export function interpretDraft(raw: string, base: SharedSelection, sites: Location[], calendar: Calendar, layout?: Layout) {
  const q = activeTerms(raw.normalize("NFKC").trim()).replace(/きょう/g,"今日");
  const groups = placeGroups(q, sites);
  // Keep B visible between "マルート前と" and a complete second location.
  const join = q.lastIndexOf("と");
  const tail = normalize(q.slice(join + 1).replace(/^[、,]/, ""));
  const partialPair = join > 0 && groups.length === 1 && placeGroups(q.slice(0, join), sites).length === 1 &&
    (!tail || sites.some(site => normalize(nameOf(site)).startsWith(tail)) ||
      regions.some(([words]) => words.split("|").some(word => normalize(word).startsWith(tail))));
  let card: Card = groups.length > 1 || partialPair || /と比較|比べ|どっち|比較|どちら|vs/i.test(q) ? "compare"
    : isPlaceRanking(q) ? "rank"
    : /何時|いつ|ピーク|混む|混み|多い時間/.test(q) ? "peak" : "single";
  const named = groups.length;
  if (layout?.card && layout.card !== "none") card = layout.card;
  const dateText = q.replace(/ハロウ[ィイ]ー?ン/g, "10月31日");
  const period = assistPeriod(dateText, { date: base.date, forecast: !!base.forecast, assistDates:base.assistDates, assistEvent:base.assistEvent }, calendar);
  const active = base.view !== "home" && !base.areaIds && !base.all && !base.slots;
  const days = period.explicit ? period.days : selectedDays(base);
  const comparePrior = "comparePrior" in period;
  if (comparePrior) card = groups.length >= 2 ? "compare" : "single";
  if ((period.days || "multipleDates" in period) && groups.length < 2 && card === "compare") card = "single";
  const first = firstObservationHour(period.date);
  const { parsed:parsedTime, preset } = assistTime(q,period.date,base.hour);
  const ageIds = [...new Set([...q.matchAll(/(?<!\d)([0-7])0代|70歳以上|男性|女性/g)].map(m =>
    m[1] ? Number(m[1]) : m[0] === "男性" ? 8 : m[0] === "女性" ? 9 : 7))];
  const resetAge = clearsAttribute(q.replace(/(年代|年齢|性別)は問わず/g,"$1を問わず"));
  const age = !resetAge && ageIds.length === 1 ? ageIds[0] : null;
  const askAge = !resetAge && (layout?.showAge === "ask" || layout?.showGender === "ask" || ageIds.length > 1 || (age === null && /若い|若者|若年|高齢|シニア|年代|学生|\d代/.test(q)));
  const ageGiven = askAge || age !== null || resetAge;
  // A single date edits the displayed sites, like selecting a day in the calendar.
  const dateEdit = active && (base.view === "chart" || base.view === "compare") && base.places.length > 0 &&
    !named && !ageGiven && card === "single" && !period.days;
  const time = period.hasDate && !dateEdit && !(comparePrior && active) && parsedTime.kind === "inherit" && card !== "peak"
    ? { kind: "range" as const, from: first, to: 23 }
    : parsedTime;
  const issue = limitations(q) ? "このデータで調べられるのは観測地点の延べ通過数です。"
    : groups.length > 2 ? "比較する場所を2つまでに絞ってください。"
    : "";
  const window = time.kind === "range" ? [time.from, time.to] : undefined;
  const hour = time.kind === "hour" ? time.hour : window?.[0] ?? Math.max(first, base.hour);
  const plan: SharedSelection = {
    date: period.date, forecast: period.forecast, age, hour,
    from: window?.[0] ?? first, to: window?.[1] ?? 23,
    metric: window ? (/平均/.test(q) ? "mean" : "sum") : "hour",
    version: base.version, revision: base.revision, view: "chart", area: null, zoom: 0, all: false, places: [],
  };
  const askTime = (!preset && layout?.showTime === "ask") || time.kind === "ask" || time.kind === "pair";
  const timeGiven = time.kind !== "inherit";
  const specified = period.explicit || ageGiven || timeGiven;
  const filtersOnly = !groups.length && specified && card === "single";
  const selectedCount = active && base.view === "chart" && base.places.length === 1 &&
    /^(?:どれくらい|どのくらい|何人)(?:の?人(?:が)?)?(?:通る|とおる|通った|通ってる)(?:の|のか|のですか)?[?。]*$/.test(q.replace(/\s/g,""));
  const recognized = selectedCount || (!!layout && layout.card !== "none" && (card !== "single" || layout.readiness === "select")) || specified || groups.length > 0 || card !== "single";
  const scope = active && base.view !== "rank" ? base.places : [];
  const weeklyComparison = "weeklyComparison" in period && !!period.weeklyComparison;
  const review = reviewInput(q, card, named >= 2 || (!named && scope.length === 2),
    !!days && days.length > 1, weeklyComparison, parsedTime.kind === "inherit");
  let replace = false;
  const eventName = "eventPeriod" in period ? period.eventPeriod : !period.explicit ? base.assistEvent : undefined;
  if (days && (days.length > 1 || eventName)) {
    plan.assistDates = days;
    if (comparePrior && period.forecast) plan.assistForecastDate = period.date;
    else if (!period.explicit) plan.assistForecastDate = base.assistForecastDate;
    if (eventName) plan.assistEvent = eventName;
  }
  if (active) {
    if (!ageGiven) plan.age = base.age;
    if (!timeGiven && card !== "peak") {
      Object.assign(plan, observationWindow(base,plan.date));
      plan.metric = base.metric === "peak" ? "hour" : base.metric;
    }
    if (!groups.length && layout?.showLocation !== "ask" && (recognized || /日付|期間|カレンダー|\d+月|\d+\//.test(q)) && card !== "rank") {
      if (base.view === "rank" && card === "single" && !comparePrior) card = "rank";
      else {
        const keep = card === "peak" ? scope.slice(0,1) : scope;
        if (keep.length === 2) card = "compare";
        for (const site of keep) groups.push([site]);
      }
    } else if (groups.length === 1 && scope.length && !partialPair &&
        (card === "compare" || (card === "single" && !specified && !/変更|だけ|のみ/.test(q)))) {
      if (scope.length === 1 && (groups[0].length !== 1 || groups[0][0] !== scope[0])) {
        groups.unshift([scope[0]]);
        card = "compare";
      } else if (scope.length === 2 && !specified) {
        replace = true;
      }
    }
  }
  // UI requests can open missing fields but never manufacture a valid selection.
  if (layout?.showLocation === "ask" && !named && !groups.length && active && card === "compare" && scope.length === 1)
    groups.push([scope[0]]);
  const picker = layout && (layout.showAge !== "hide" || layout.showGender !== "hide") ? "age" as const
    : layout && (layout.showCalendar !== "hide" || layout.multiDay === "yes") ? "date" as const
    : ageGiven ? "age" as const : period.explicit || /\d+月|\d+\/|日付|期間|カレンダー/.test(q) ? "date" as const : undefined;
  const incomplete = incompletePhrase(q);
  const previousActual = !issue && "previousActual" in period ? period.previousActual : undefined;
  return { eventPeriod:"eventPeriod" in period, plan, card, groups, named, comparePrior, preset, ageGiven, timeGiven, hasDate:period.hasDate, askTime, askAge, issue:issue || period.issue || "", nonDateIssue:issue,
    previousActual, recognized, filtersOnly, replace, picker, incomplete, review, weeklyComparison, inheritedTime:parsedTime.kind === "inherit" };
}

// Keep unambiguous inputs and previous-day comparisons on the device.
export function needsLayout(text: string, draft: ReturnType<typeof interpretDraft>, assess = false) {
  if (!text.trim() || draft.comparePrior || draft.eventPeriod) return false;
  if (draft.incomplete || draft.nonDateIssue) return false;
  if (draft.issue && !(assess && draft.weeklyComparison)) return false;
  if (assess && draft.review) return draft.review !== "unsupported";
  const count = draft.card === "rank" ? 0 : draft.card === "compare" ? 2 : 1;
  const exact = draft.groups.length === count && draft.groups.every(g => g.length === 1)
    && new Set(draft.groups.flat()).size === count;
  return !draft.recognized || draft.replace || draft.askAge || draft.askTime ||
    (!exact && !draft.filtersOnly);
}

// After a pause a connector continues the previous phrase. A new value replaces the input.
export function continuePhrase(previous: string, value: string) {
  if (!previous || !value || previous.length + value.length > 160) return value;
  const suffix = value.normalize("NFKC");
  return /^(?:と|の|から|まで|[、,〜~]|にしぼ|に絞)/.test(suffix) ||
    (/\d+\/\d$/.test(previous.normalize("NFKC")) && /^\d$/.test(suffix)) ||
    (/代$/.test(previous) && /^(女性|男性)/.test(suffix))
    ? previous + value : value;
}
