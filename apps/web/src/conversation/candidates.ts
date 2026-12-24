import type { Turn } from "../../../../src/conversation/contract.js";
import { conditionValue, metricAlternatives, type ConditionField, type ConditionSpec } from "../../../../src/conversation/conditions.js";
import {
  attributeReset, clearsAttribute, clearTimeFilter, clocks, firstObservationHour, readTime, wholeDayFilter,
} from "../../../../src/conversation/time.js";
import { parseProportion } from "../../../../src/conversation/proportion.js";
import { TOKEN } from "../../../../src/conversation/calendar.js";
import { activeTerms } from "./edits.js";
import { aliases } from "./place-aliases.js";

type Span = [number, number];
type Source = "text" | "pending";
type Anchor = { source: Source; span: Span };

// Indices belong to the original UTF-16 string. A single grapheme can contract
// (half-width kana with a voicing mark) or expand under NFKC.
const graphemes = new Intl.Segmenter("ja", { granularity: "grapheme" });
function indexText(text: string) {
  const offsets: Span[] = [];
  let q = "";
  for (const { segment, index } of graphemes.segment(text)) {
    let normalized = segment.normalize("NFKC").toLowerCase().replace(/[−‐–—]/g, "-");
    if (!normalized.trim()) {
      // Keep a date's last digit distinct from a following clock ("6/13 12時").
      if (!/(?:\d{4}-\d{1,2}-\d{1,2}|\d{1,2}\/\d{1,2})$/.test(q)) continue;
      normalized = " ";
    }
    q += normalized;
    for (let i = 0; i < normalized.length; i++) offsets.push([index, index + segment.length]);
  }
  const original = ([from, to]: Span): Span => [offsets[from][0], offsets[to - 1][1]];
  return { q, original };
}

// The selector can return part of a longer location alias. Resolving only
// that fragment must not silently select the camera for the shorter name.
export function originalPlaceEvidence(text: string, span: Span | undefined, ids: readonly string[]) {
  const { q, original } = indexText(text);
  const hits: { id: string; span: Span }[] = [];
  for (const [i, entry] of aliases.entries()) {
    const id = String(i + 1).padStart(2, "0");
    for (const alias of entry.split("|")) {
      const key = indexText(alias).q;
      for (let at = q.indexOf(key); key && at !== -1; at = q.indexOf(key, at + key.length))
        hits.push({ id, span: original([at, at + key.length]) });
    }
  }
  const contains = (outer: Span, inner: Span) => outer[0] <= inner[0] && outer[1] >= inner[1];
  const longer = (match: Span, inner: Span) => contains(match, inner) &&
    (match[0] < inner[0] || match[1] > inner[1]);
  if (!span) {
    // Omitted place evidence cannot silently leave an explicit other camera
    // on the old map. A shorter alias covered by a longer one is ignored.
    return hits.every(hit => ids.includes(hit.id) ||
      hits.some(other => longer(other.span, hit.span)));
  }
  return !hits.some(hit => ids.includes(hit.id) && contains(span, hit.span) &&
    hits.some(other => other.id !== hit.id && longer(other.span, hit.span) &&
      !contains(span, other.span)));
}

// A range, pair or comparison is one value. Keep both endpoints and the
// connecting words in its evidence, including the inclusive 台 marker.
function extent(q: string, pattern: RegExp): Span | undefined {
  const hits = [...q.matchAll(pattern)];
  const last = hits.at(-1);
  if (last) return [hits[0].index, last.index + last[0].length];
}

function placeSpan(q: string, t: Turn): Span | undefined {
  const p = t.candidate;
  if (p.areaIds || p.view === "rank") {
    return extent(q, /(?:富山駅|とやまえき|駅前|駅周辺|駅エリア|総曲輪|そうがわ|西町)(?:エリア|周辺)?/g);
  }
  const hits: Span[] = [];
  for (const id of p.places) {
    const words = aliases[Number(id) - 1]?.split("|") ?? [];
    if (id === "09") words.push("とやまえき");
    for (const word of words) {
      const at = q.indexOf(word);
      if (at >= 0) hits.push([at, at + word.length]);
    }
  }
  if (hits.length) return [Math.min(...hits.map(h => h[0])), Math.max(...hits.map(h => h[1]))];
  if (t.base.view === "rank") return extent(q, /\d+(?:位|番目)/g);
}

const wholeDay = new RegExp(wholeDayFilter.source, "g");
const ratio = /[+-]?(?:(?:\d*\.)?\d+(?:%|パーセント|割(?!合))|\d+[人件]に[+-]?\d+[人件])/g;
const metric = {
  hour: /時間別|時刻別|1時間ごと/g,
  sum: /合計|総数|累計|トータル/g,
  mean: /(?:1|一)?時間(?:あたり|当たり|の?平均)|毎時|平均/g,
  peak: /ピーク|ぴーく|いつ|何時|最大|一番|最も|混雑|混む/g,
};

// The browser already resolved values with the site's calendar, observation
// window and location dictionary. Only explicit changes get a question, even
// when a value equals the current selection. Never infer one from a state diff.
export function groundedCandidates(t: Turn, pending?: string): ConditionSpec[] {
  const specs = new Map<ConditionField, ConditionSpec>();
  let pendingClock: { anchor: Anchor; start: boolean } | undefined;
  function collect(text: string, source: Source) {
    const { q: raw, original } = indexText(text);
    const q = activeTerms(raw);
    function set(field: ConditionField, hit?: Span, anchors?: Anchor[]) {
      if (!hit) return;
      const id = field + "1";
      const candidate = { id, source, span: original(hit), value: conditionValue(t, field),
        ...(anchors?.length === 2 && { anchors }) };
      specs.set(field, { field, op: "SET", candidates: [candidate] });
    }
    function unset(field: ConditionField, op: "UNKNOWN" | "CLEAR") {
      specs.set(field, { field, op, candidates: [] });
    }

    set("place", placeSpan(q, t));
    const p = t.candidate;
    const week = extent(q, /先週|前週|昨週|翌週|来週|前の週|(?<![\d一二三四五六七八九十])[一1]週間前/g);
    const day = extent(q, TOKEN);
    const weekday = p.baseline !== "usual" ? extent(q, /[日月火水木金土]曜(?:日)?/g) : undefined;
    set("date", day ?? weekday ?? extent(q, /最新|直近(?![4四](?:回|週))/g)
      ?? (p.baseline !== "week" || p.date !== t.base.date ? week : undefined));
    set("forecast", extent(q, /実測|実績|実際の通過|予測|予報|予想|見込まれ|見込み(?=の?(?:推移|グラフ|折れ線))/g));

    const attrQuery = q.replace(attributeReset, m => " ".repeat(m.length));
    const age = extent(attrQuery, /\d+代|70歳以上|0~9歳|子供|子ども|女性|女子|男性|男子/g);
    if (age && p.age != null) set("age", age);
    else if (clearsAttribute(q)) unset("age", "CLEAR");

    const time = readTime(q, t.base.hour, source === "text" ? pending : undefined, firstObservationHour(p.date));
    const bounds = extent(q, clocks);
    const anchors = [...q.matchAll(clocks)].map(m => ({ source, span: original([m.index, m.index + m[0].length]) }));
    if (time.kind === "ask") {
      if (time.from != null || time.to != null) {
        unset("time", "UNKNOWN");
        if (source === "pending" && anchors.length === 1)
          pendingClock = { anchor: anchors[0], start: time.from != null };
      }
    } else if (clearTimeFilter.test(q)) unset("time", "CLEAR");
    else if (time.kind !== "inherit") {
      if (time.kind === "range" && pendingClock && anchors.length === 1) {
        if (pendingClock.start) anchors.unshift(pendingClock.anchor);
        else anchors.push(pendingClock.anchor);
      }
      set("time", bounds ?? extent(q, wholeDay), anchors);
      if (time.kind === "pair") set("baseline", bounds);
    }
    if (p.baseline === "week") set("baseline", week ?? (day && /比較|比べ|差/.test(q) ? day : undefined));
    if (p.baseline === "usual") set("baseline", extent(q, /普段|ふだん|いつもの|通常の|(?:直近|過去|直前|これまで)[4四](?:回|週)/g));
    if (t.base.baseline && !p.baseline && /当日だけ/.test(q)) unset("baseline", "CLEAR");
    set("metric", extent(q, metric[p.metric]));

    const factor = parseProportion(q);
    if (factor?.kind === "invalid") unset("ratio", "UNKNOWN");
    else if (factor && factor.ratio === t.ratio) set("ratio", extent(q, ratio));
  }

  // Only an active clarification can supply pending text. This function
  // deliberately never looks for candidates in ordinary session history.
  if (pending) collect(pending, "pending");
  collect(t.text, "text");
  if (t.need === "direct" && t.candidate.view !== "usual" && ["sum", "mean"].includes(t.candidate.metric)) {
    const choices = metricAlternatives(t.text);
    if (choices) specs.set("metric", choices);
  }
  return [...specs.values()];
}
