import { clarificationChoices } from "./answer-controls.js";
import { firstObservationHour, readTime } from "../../../../src/conversation/time.js";
import { parseProportion } from "../../../../src/conversation/proportion.js";
import { isIsoDate } from "../../../../src/contracts/dates.js";
import type { ToolCall } from "../../../../src/conversation/contract.js";
import type { Resolution } from "./answer-controls.js";

type Plan = {
  date: string; from: number; to: number; hour: number; metric: string;
  places: { locationId: string }[]; view: string; forecast?: boolean;
  areaIds?: string[]; area?: string | null; all?: boolean; age?: number | null;
};
type Request = {
  task: Plan; mode: string; issue?: string | null; clarify?: string;
  q?: string; notice?: string; question?: string; pendingTask?: Plan;
  pendingRatio?: number; pendingSlots?: number[]; operation?: string; tool?: ToolCall;
  ratio?: number; comparison?: unknown;
};

const ranges = {
  morning: { from: 6, to: 9, phrase: /朝/ },
  am: { from: 0, to: 11, phrase: /午前中?/ },
  noon: { from: 11, to: 13, phrase: /昼/ },
  afternoon: { from: 12, to: 17, phrase: /午後/ },
  evening: { from: 16, to: 18, phrase: /夕方/ },
  night: { from: 19, to: 22, phrase: /夜/ },
};

// Recognize an approximation only when it describes one actual clock.
const approximateClock = /(?:(?:午前|午後)?(?:\d+|[〇一二三四五六七八九十]+)時(?:台)?|正午)(?:(?:半|[0-5]?\d分|前後|過ぎ)(?:頃|ごろ)?|頃|ごろ)|(?:午前|午後)?\d+:[0-5]\d(?!\d)(?:頃|ごろ)?/;

const labels: Record<string, string> = {
  share: "指定の割合を通過数に掛ける試算としました。",
  rate: "通過数の増減率としました。",
  week: "前週の同じ時間帯と比較しました。",
  top: "表示中の上位5地点を対象としました。",
  all: "全対象地点で比較しました。",
  sum: "時間帯の合計としました。",
  mean: "1時間あたりの平均としました。",
  selected: "選択中の条件で通過数を集計しました。",
  series: "選択中の条件で時間ごとの推移を集計しました。",
  compare: "選択中の2地点の通過数を比較しました。",
};

function timeOptions(req: Request): string[] {
  const q = req.q ?? "";
  const first = firstObservationHour(req.task.date);
  const time = readTime(q, req.task.hour, undefined, first);
  // The time question must be the only notice. A calendar, source or
  // attribute conflict must still be resolved by the user.
  if (time.kind !== "ask" || time.question !== req.notice) return [];
  if (/(?:朝|午前中?|昼|午後|夕方|夜)(?:以降|以前|から|まで|より|の?全体)/.test(q)) return [];
  if (time.question === "何時台から何時台までを見ますか？") {
    const actions = Object.entries(ranges).filter(([, range]) => range.phrase.test(q)).map(([action]) => action);
    return actions.length === 1 ? actions : [];
  }
  if (time.question !== "1時間単位で集計します。何時台を見ますか？") return [];
  const normalized = q.normalize("NFKC");
  if (!approximateClock.test(normalized)) return [];
  const precise = normalized.replace(approximateClock, clock => clock
    .replace(/半|[0-5]?\d分|頃|ごろ|前後|過ぎ/g, "")
    .replace(/:[0-5]\d/, "時"));
  const resolved = readTime(precise, req.task.hour, undefined, first);
  if (resolved.kind !== "hour") return [];
  const rest = normalized.replace(approximateClock, "");
  if (Object.values(ranges).some(range => range.phrase.test(rest) &&
      (resolved.hour < range.from || resolved.hour > range.to))) return [];
  return ["h" + resolved.hour];
}

export function automaticOptions(req: Request): { hint: string; options: string[] } | undefined {
  if (!req.issue || !isIsoDate(req.task.date) || parseProportion(req.q ?? "")?.kind === "invalid") return;
  const weekdays = [...(req.q ?? "").matchAll(/([日月火水木金土])曜/g)];
  if (weekdays.some(([, day]) => day !== "日月火水木金土"[new Date(req.task.date + "T00:00:00Z").getUTCDay()])) return;
  let hint = req.clarify;
  let options: string[] = [];
  if (req.issue === "clarify" || req.issue === "notice") {
    if (hint) {
      if ((hint === "intent" || hint === "hour") &&
          (req.pendingRatio == null || !Number.isFinite(req.pendingRatio) ||
           req.pendingRatio < 0 || req.pendingRatio > 100)) return;
      options = clarificationChoices(req).map(([token]) => typeof token === "number" ? "h" + token : token);
    } else if (req.issue === "clarify" &&
               req.question === "どの日付・時刻・地点と比べますか？ 例「翌週と比較」") {
      hint = "compare";
      options = ["week"];
    } else if (req.issue === "notice") {
      hint = "time";
      options = timeOptions(req);
    }
  } else if (req.issue === "unknown") {
    if (/ありがとう|助かる/.test(req.q ?? "")) return;
    hint = "unknown";
    options = ["selected", "series"];
    if (!req.task.areaIds && req.task.places.length === 2) options.push("compare");
  }
  if (!hint || !options.length) return;
  return { hint, options: [...new Set(options), "unavailable"] };
}

// The conversation engine is JavaScript. These typed request fields are the
// subset used at its boundary; the engine retains its full local map state.
type Engine = {
  route(text: string, task: Plan, signal: AbortSignal): Promise<Request>;
  resolveChoiceRequest(req: Request, choice: Resolution, committed: Plan, signal: AbortSignal): Promise<Request>;
};

export async function applyAutomatic(req: Request, action: string, committed: Plan, signal: AbortSignal, engine: Engine) {
  signal.throwIfAborted();
  const allowed = automaticOptions(req);
  if (!allowed?.options.includes(action)) throw new Error("Unexpected automatic resolution");
  const unavailable = { ...req, issue: "unavailable", clarify: undefined, mode: "agent",
    operation: undefined, tool: undefined, comparison: undefined, task: committed };
  if (action === "unavailable") return unavailable;

  const task = req.pendingTask ?? req.task;
  const hour = /^h\d+$/.test(action) ? Number(action.slice(1)) : undefined;
  let assumption = labels[action];
  let next: Request;
  if (req.clarify) {
    if (hour != null) assumption = (req.clarify === "end" ? "終了時刻を" :
      req.clarify === "start" ? "開始時刻を" : "試算時刻を") + hour + "時台としました。";
    else if (req.clarify === "attribute") assumption = "年代・性別の絞り込みを外しました。";
    next = await engine.resolveChoiceRequest(req, (hour ?? action) as Resolution, committed, signal);
  } else if (allowed.hint === "time") {
    const range = ranges[action as keyof typeof ranges];
    const explicit = hour != null ? hour + "時台"
      : Math.max(range.from, firstObservationHour(task.date)) + "〜" + range.to + "時台";
    // Remove the clock approximation before rerouting so the parser does
    // not see two different clocks. Preserve all other text and conditions.
    const q = (req.q ?? "").normalize("NFKC");
    const corrected = hour == null ? q.replace(range.phrase, explicit)
      : q.replace(approximateClock, explicit);
    assumption = explicit + "として集計しました。";
    next = await engine.route(corrected, committed, signal);
  } else {
    const queries: Record<string, string> = {
      selected: "通過数", series: "時間別の推移", compare: "2地点の通過数を比較", week: "前週と比較",
    };
    // Unknown requests may not carry an inherited area in the candidate.
    const context = allowed.hint === "unknown" && committed.areaIds && !task.areaIds
      ? { ...task, areaIds: committed.areaIds, all: committed.all } : task;
    if (context.areaIds && (action === "compare" || action === "series")) return unavailable;
    next = await engine.route(queries[action], context, signal);
  }

  signal.throwIfAborted();
  const areas = task.areaIds ?? (task.places === committed.places ? committed.areaIds : undefined);
  if (next.issue || next.task.view === "help" || next.task.view === "home" ||
      next.task.date !== task.date || Boolean(next.task.forecast) !== Boolean(task.forecast) ||
      (areas && next.task.areaIds?.join(",") !== areas.join(","))) return unavailable;
  if (action === "compare" && next.task.places.length !== 2) return unavailable;
  if (next.mode === "agent" && !next.tool && !next.comparison) {
    const tools: Record<string, ToolCall> = {
      minimum: { name: "comparePlaces", operation: "minimum" },
      rate: { name: "comparePlaces", operation: "rate" },
      share: { name: "comparePlaces", operation: "share" },
      hours: { name: "timeSeries", operation: "hours" },
      best: { name: "timeSeries", operation: "best" },
    };
    const tool = next.operation ? tools[next.operation] : undefined;
    if (!tool) return unavailable;
    next = { ...next, tool };
  }
  return { ...next, assumption };
}
