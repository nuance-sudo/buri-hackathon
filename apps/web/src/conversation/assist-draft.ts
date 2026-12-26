import type { Location } from "../../../../src/contracts/models.js";
import { cameraNames, type Card } from "../../../../src/conversation/assist.js";
import { resolveDate, type Calendar } from "../../../../src/conversation/calendar.js";
import { firstObservationHour, readTime } from "../../../../src/conversation/time.js";
import { aliases } from "./place-aliases.js";
import { activeTerms } from "./edits.js";
import { limitations } from "./read-tools.js";
import type { SharedSelection } from "./selection-state.js";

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

export function interpretDraft(raw: string, base: SharedSelection, sites: Location[], calendar: Calendar) {
  const q = activeTerms(raw.normalize("NFKC").trim());
  const groups = placeGroups(q, sites);
  // Keep B visible between "マルート前と" and a complete second location.
  const join = q.lastIndexOf("と");
  const tail = normalize(q.slice(join + 1).replace(/^[、,]/, ""));
  const partialPair = join > 0 && groups.length === 1 && placeGroups(q.slice(0, join), sites).length === 1 &&
    (!tail || sites.some(site => normalize(nameOf(site)).startsWith(tail)) ||
      regions.some(([words]) => words.split("|").some(word => normalize(word).startsWith(tail))));
  const card: Card = groups.length > 1 || partialPair || /と比較|比べ|どっち|比較|どちら|vs/i.test(q) ? "compare"
    : /ランキング|多い場所|多いところ|多い順|上位|どこが|どこに/.test(q) ? "rank"
    : /何時|いつ|ピーク|混む|混み|多い時間/.test(q) ? "peak" : "single";
  const dateText = q.replace(/ハロウ[ィイ]ー?ン/g, "10月31日");
  const period = resolveDate(dateText, { date: base.date, forecast: !!base.forecast }, calendar);
  const first = firstObservationHour(period.date);
  const time = readTime(q, base.hour, undefined, first);
  const ageIds = [...new Set([...q.matchAll(/(?<!\d)([0-7])0代|70歳以上|男性|女性/g)].map(m =>
    m[1] ? Number(m[1]) : m[0] === "男性" ? 8 : m[0] === "女性" ? 9 : 7))];
  const age = ageIds.length === 1 ? ageIds[0] : null;
  const askAge = ageIds.length > 1 || (age === null && /若い|若者|若年|高齢|シニア|年代|学生|\d代/.test(q) && !/全年代/.test(q));
  const issue = limitations(q) ? "このデータで調べられるのは観測地点の延べ通過数です。"
    : groups.length > 2 ? "比較する場所を2つまでに絞ってください。"
    : period.issue || (period.dates || period.pairedForecast || period.week ? "一度に表示する日付は1日です。" : "");
  const window = time.kind === "range" ? [time.from, time.to] : undefined;
  const hour = time.kind === "hour" ? time.hour : window?.[0] ?? Math.max(first, base.hour);
  const plan: SharedSelection = {
    date: period.date, forecast: period.forecast, age, hour,
    from: window?.[0] ?? first, to: window?.[1] ?? 23,
    metric: window ? (/平均/.test(q) ? "mean" : "sum") : "hour",
    version: base.version, revision: base.revision, view: "chart", area: null, zoom: 0, all: false, places: [],
  };
  const askTime = time.kind === "ask" || time.kind === "pair";
  return { plan, card, groups, askTime, askAge, issue };
}
