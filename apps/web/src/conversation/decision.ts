import { gate } from "../../../../src/conversation/direct/dispatch.mjs";
import { dispatchRequest, dispatchReply, type Dispatch, type DispatchReply } from "../../../../src/conversation/dispatch.js";
import { difficulty } from "./difficulty.js";
import { confirmed, extractedSelection, selectedText, validExtraction, verifiedPlace, type Picked } from "./span-trial.js";
import { verifyAnalysis } from "../../../../src/conversation/analysis.js";
import { projectAnalysis } from "./analysis-sample.js";
import type { DemoData } from "./snapshot.js";
import type { Comparison } from "./period-answer.js";
import { automaticOptions, groundedOptions } from "./automatic.js";
import { groundedCandidates } from "./candidates.js";
import { localConditionReply } from "../../../../src/conversation/condition-decision.js";
import { applyConditions, conditionValue } from "../../../../src/conversation/conditions.js";
import { apiUrl } from "../api/url.js";
import { edgeOriginAllowed } from "../api/edge-origin.js";
import { expectedTool, maxTurnBytes, purposeForTurn, reconcile, resolvePurpose, response, selection, turn } from "../../../../src/conversation/contract.js";
import { evidence } from "../../../../src/conversation/review.js";
import type { Purpose, Selection, Turn } from "../../../../src/conversation/contract.js";
import type { Location } from "../../../../src/contracts/models.js";

type Plan = Omit<Selection, "places" | "zoom" | "area"> & { places: Location[]; zoom?: number; area?: string | null };
type Request = {
  grounded?: boolean;
  options?: { index: number; request: Request }[];
  mode: "agent" | "component"; task: Plan; issue?: string; operation?: string; notice?: string;
  purpose?: Purpose; rate?: boolean; pending?: string;
  slots?: number[]; ratio?: number; comparison?: Comparison; fixedArea?: boolean; multi?: boolean; eventQuery?: boolean;
};
type Entry = { query: string; result?: Plan; comparison?: Comparison; mode?: string; manual?: boolean; issue?: string };

// Keep the entire session locally. Fit the newest whole questions in the wire
// budget after reserving the current text and the full, authoritative selection.
function sessionHistory(log: Entry[], input: Turn) {
  const encoder = new TextEncoder();
  let remaining = maxTurnBytes - encoder.encode(JSON.stringify(input)).length;
  const history: string[] = [];
  for (let i = log.length - 1; i >= 0; i--) {
    const entry = log[i];
    if (entry.manual || (entry.issue && i !== log.length - 1)) continue;
    const query = entry.query.slice(0, 600);
    const bytes = encoder.encode(JSON.stringify(query)).length + (history.length ? 1 : 0);
    if (bytes > remaining) break;
    remaining -= bytes;
    history.push(query);
  }
  return history.reverse();
}
type Auth = { guest?: boolean; token: string; onUnauthorized: () => void } | null;

// VITE_CONVERSATION_ORIGIN is fixed when the team bundle is built. Keep the previous API for rollback.
const dateOnly = /^(?:最新|直近|一昨日|昨日|今日|本日|明日|明後日|(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2}|(?:\d{4}\/)?\d{1,2}\/\d{1,2})(?:の?(?:実測|実績|予測))?(?:に戻って|にして|を見せて|を表示して|を表示|は)?[?。]?$/;

export function allowedTeamOrigin(origin: string) {
  return directOrigin.test(origin) || edgeOriginAllowed(origin);
}
const directOrigin = /^https:\/\/(?:[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com|[a-z0-9]+\.[a-z0-9]+\.lambda-web\.ap-northeast-1\.on\.aws)$/;

export function project(plan: Plan) {
  const { view, places, date, hour, from, to, age, metric, area, all, zoom } = plan;
  return selection.parse({ view, forecast: plan.forecast, places: places.map(p => p.locationId), date, hour, from, to,
    age, metric, baseline: plan.baseline ?? undefined, slots: plan.baseline === "pair" ? plan.slots : undefined,
    areaIds: plan.areaIds, area: area ?? null, all, zoom: zoom ?? 0 });
}

export function assertPlan(plan: Plan, sites: Location[]) {
  const valid = project(plan);
  if (valid.view === "help" || plan.places.some(p => !sites.includes(p))) throw new Error("Invalid map selection");
}

// Inspect the original operands before applying a model correction. The old
// reading can still be a comparison or proportion even if the new one is not.
function operandTurn(req: Request, base: Plan, text: string) {
  const need = req.slots ? "hours" : req.ratio !== undefined ? "share" : "direct";
  const parsed = turn.safeParse({ version: 2, phase: "submit", text, history: [], need,
    base: project(base), candidate: project(req.task), slots: req.slots, ratio: req.ratio });
  return parsed.success ? parsed.data : undefined;
}

// Keep the adjacent daypart with the selected clock. Never borrow a qualifier
// across a clause boundary or from the withdrawn hour.
function withDaypart(text: string, pick: Picked): Picked {
  if (pick.field !== "time" || pick.op !== "SET" || pick.meaning !== "hour") return pick;
  const [start, end] = pick.span.slice(1).split("_").map(Number);
  if (!/^[0-9０-９〇一二三四五六七八九十]+(?:時|[:：]00)/.test(text.slice(start, end))) return pick;
  const prefix = /(?:午前|午後|朝|夕方|夜)\s*(?:の\s*)?$/.exec(text.slice(0, start));
  return prefix ? { ...pick, span: "T" + prefix.index + "_" + end } : pick;
}

// Reuse a complete local reading only for aligned, explicit operands.
// An ambiguous fragment, a correction with alternative candidates or a pending reply
// still takes the reconstruction path. Both paths run confirmed/verifiedPlace.
function sameOperands(req: Request, base: Plan, text: string, picks: Picked[]) {
  if (req.pending || req.mode !== "component" || !picks.length || picks.some(p => p.op !== "SET")) return false;
  const input = operandTurn(req, base, text);
  if (!input) return false;
  const specs = groundedCandidates(input);
  return specs.length === picks.length && specs.every(spec => {
    const [candidate] = spec.candidates;
    if (spec.op !== "SET" || spec.candidates.length !== 1 || candidate.anchors) return false;
    const span = picks.find(p => p.field === spec.field)?.span;
    if (!span) return false;
    const [start, end] = candidate.span;
    if (span === "T" + start + "_" + end) return true;
    // A district name alone can also denote a camera. Preserve an explicit
    // area suffix when the selected text is exactly the preceding name.
    const suffix = text.slice(start, end).match(/(?:エリア|周辺)$/)?.[0];
    return spec.field === "place" && req.task.areaIds?.length === 1 && !!suffix &&
      span === "T" + start + "_" + (end - suffix.length);
  });
}

export async function requireReply(result: Response, team: boolean, auth?: Auth) {
  if (!result.ok) {
    if (team && result.status === 401) auth?.onUnauthorized();
    const error = new Error("Conversation unavailable");
    if (result.status === 429) {
      const body = await result.json().catch(() => null);
      if (body?.code === "AGENT_DAILY_LIMIT") error.name = "AgentDailyLimit";
      if (body?.code === "AGENT_EVENT_LIMIT") error.name = "AgentEventLimit";
      if (team && body?.code === "DAILY_USER_LIMIT") error.name = "DailyLimit";
    }
    if (team && result.status === 410) error.name = "TrialEnded";
    throw error;
  }
}

export function selectiveDecisionsEnabled() {
  return import.meta.env.VITE_PUBLIC_SITE === "true" &&
    import.meta.env.VITE_LEGACY_ROUTING !== "true" &&
    import.meta.env.VITE_DIRECT_SPANS !== "false" &&
    import.meta.env.VITE_SELECTIVE_DECISIONS !== "false";
}

function summary(p: Plan): Dispatch["base"] {
  return {
    sites: p.areaIds?.map(id => "area:" + id) ?? p.places.map(s => s.locationId),
    date: p.date, age: p.age, forecast: !!p.forecast, metric: p.slots ? "pair" : p.metric,
    window: p.slots ?? (p.metric === "hour" ? [p.hour] : [p.from, p.to]),
  };
}

async function selectRoute(text: string, base: Plan, log: Entry[], signal: AbortSignal,
  url: string, headers: Record<string, string>, auth?: Auth, compareWith?: number[]): Promise<DispatchReply | undefined> {
  const history = log.slice(-8).map(e => ({
    input: e.manual ? { type: "map" } : { type: "say", text: e.query },
    result: e.result && { state: summary(e.result), action: e.issue ? "clarify" : e.manual ? "map" :
      e.comparison?.kind === "dates" ? "dates" : e.mode === "agent" ? "analysis" :
      e.result.view === "chart" ? "chart" : e.result.view === "compare" ? "compare" : "read" },
  }));
  const parsed = dispatchRequest.safeParse({ dispatch: true, phase: "submit", history, base: summary(base), text, compareWith });
  if (!parsed.success) return;
  const body = JSON.stringify(parsed.data);
  if (new TextEncoder().encode(body).length > maxTurnBytes) return;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(16000)]);
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", headers, body, signal: deadline, credentials: "omit", redirect: "error" });
  } catch {
    signal.throwIfAborted();
    return;
  }
  if (res.status === 401 || res.status === 403 || res.status === 410 || res.status === 429)
    await requireReply(res, true, auth);
  if (!res.ok) return;
  const parsedReply = dispatchReply.safeParse(await res.json().catch(() => null));
  signal.throwIfAborted();
  return parsedReply.success ? parsedReply.data : undefined;
}

export async function resolveTurn({ text, base, log, req, phase, signal, auth, analysisData, trace,
  localRules = false, conditionsEnabled = import.meta.env.VITE_CONVERSATION_CONDITIONS === "true", onConditionInput, reroute, spanTrial }: {
  reroute?: (text: string, base: Plan, signal: AbortSignal, decision?: DispatchReply, original?: Request) => Promise<Request>; spanTrial?: boolean;
  text: string; base: Plan; log: Entry[]; req: Request; phase: Turn["phase"]; signal: AbortSignal;
  trace?: (stage: string) => void; localRules?: boolean; auth?: Auth; analysisData?: DemoData; conditionsEnabled?: boolean; onConditionInput?: (input: Turn) => void;
}) {
  const team = import.meta.env.VITE_TEAM_PREVIEW === "true" || import.meta.env.VITE_PUBLIC_SITE === "true";
  // The legacy selector remains available for controlled comparisons and rollback.
  const rules = (team || localRules) && import.meta.env.VITE_LEGACY_ROUTING !== "true";
  const options = req.options;
  const choose = options && phase === "submit" && selectiveDecisionsEnabled() &&
    import.meta.env.VITE_DIALOGUE_ROUTING !== "false";
  if (req.grounded && !choose) return { ...req, provider: "端末で判定" };
  const legacySpans = !rules && import.meta.env.VITE_PUBLIC_SITE === "true" &&
    import.meta.env.VITE_DIRECT_SPANS === "true" && phase === "submit";
  const risk = phase === "submit" && selectiveDecisionsEnabled()
    ? difficulty(text, req) : undefined;
  // Never spend a second submit on a validated analysis, or send a
  // missing bound / unsupported attribute to the model.
  const determined = (req.mode === "agent" && !req.issue && (!req.operation || ["best", "explain"].includes(req.operation))) ||
    (req.issue === "notice" && /何時台まで|何時台から|年代・性別/.test(req.notice ?? ""));
  const dispatching = !determined && !risk && phase === "submit" && selectiveDecisionsEnabled() &&
    import.meta.env.VITE_DIALOGUE_ROUTING !== "false" && !req.pending && reroute && gate(text, undefined, log);
  if (!choose && rules && (phase === "preview" || (req.issue && !risk && !dispatching))) return { ...req, provider: "端末で判定" };
  let url = apiUrl("conversation");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (team) {
    const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
    if ((!auth?.guest && !auth?.token) || !origin || !allowedTeamOrigin(origin)) throw new Error("Conversation unavailable");
    url = apiUrl(auth.guest ? "event/conversation" : "conversation", {}, origin);
    if (!auth.guest) headers.authorization = `Bearer ${auth.token}`;
  }
  if (choose && options) {
    trace?.("compareWith");
    const decision = await selectRoute(text, base, log, signal, url, headers, auth, options.map(o => o.index));
    signal.throwIfAborted();
    trace?.(decision?.route ?? "unresolved");
    if (decision?.reinterpreted) trace?.("bedrock");
    const refs = decision?.refs;
    const option = refs && Object.keys(refs).length === 1 && options.find(o => o.index === refs.place);
    if (option) trace?.("history." + option.index);
    return option ? { ...option.request, provider: "OpenAI Decisions" } : { ...req, provider: "条件を確認" };
  }
  if (dispatching && reroute) {
    trace?.("dispatch");
    const decision = await selectRoute(text, base, log, signal, url, headers, auth);
    signal.throwIfAborted();
    trace?.(decision?.route ?? "unresolved");
    if (!decision && dispatching === "reference" && !req.issue && req.task.view === "rank" && !/順位|ランキング|上位|多い|少ない/.test(text)) {
      return { mode: "agent", operation: "clarify", issue: "unknown", task: base,
        question: "どの地点や時間に戻しますか？", provider: "条件を確認" };
    }
    if (decision && decision.route !== "execute") {
      const next = await reroute(text, base, signal, decision, req);
      signal.throwIfAborted();
      if (next !== req && (next.issue || next.comparison || next.mode === "component"))
        return { ...next, provider: "OpenAI Decisions" };
      req = next;
    }
    if (req.issue) return { ...req, provider: "端末で判定" };
  }
  const direct = legacySpans || !!risk;
  // A date-only calendar operation is already fully grounded by the local parser.
  if (direct && !req.issue && req.mode === "component" && req.task.view === "when" &&
      dateOnly.test(text.normalize("NFKC").replace(/\s/g, "")))
    return { ...req, provider: "日付指定" };
  const directDeadline = direct ? AbortSignal.any([signal, AbortSignal.timeout(16000)]) : undefined;
  const useConditions = (rules || conditionsEnabled || direct) && phase === "submit";
  const original = text;
  let picks: Picked[] | undefined;
  const b = spanTrial ?? (import.meta.env.VITE_EXTRACTION_TRIAL === "true" &&
    (globalThis as { __spanTrial?: boolean }).__spanTrial);
  if (direct || (!rules && !team && useConditions && b)) {
    const ask = () => ({ task: base, mode: "agent", issue: "clarify", operation: "clarify",
      provider: direct ? "OpenAI Decisions" : "条件を確認", question: "条件を確定できませんでした。どの条件で集計しますか？" });
    const body = JSON.stringify({ ...(direct && { directSpans: true }), phase, text, base: project(base), pending: req.pending,
      history: log.filter((e, i) => !e.manual && (!e.issue || i === log.length - 1)).map(e => e.query).slice(-3) });
    if (new TextEncoder().encode(body).length > maxTurnBytes) return ask();
    trace?.("spans");
    const result = await fetch(direct ? url : "./extraction", {
      method: "POST", headers, body, signal: directDeadline ?? signal, credentials: "omit", redirect: "error",
    });
    trace?.("http." + result.status);
    if (direct) await requireReply(result, team, auth);
    else if (!result.ok) throw Error("Extraction unavailable");
    const selection = await result.json();
    directDeadline?.throwIfAborted();
    // Keep locally established limitations and outstanding questions. A
    // successful extraction of a place/hour cannot make unavailable data exist.
    if (direct && req.issue && !risk) return { ...req, provider: "条件を確認" };
    if (direct) {
      const checked = extractedSelection.safeParse(selection);
      if (!checked.success || "ask" in checked.data || !validExtraction(original, checked.data.picks)) return ask();
      picks = checked.data.picks;
      for (const p of picks) trace?.([p.field, p.op, p.span].join("."));
      if (risk && (checked.data.purpose === "clarify" ||
          (risk.purpose && checked.data.purpose !== risk.purpose) ||
          (risk.required && !picks.some(p => p.field === risk.required && p.op === "SET")) ||
          (req.issue && picks.some(p => p.field !== risk.required && p.field !== "metric")))) return ask();
      if (risk) {
        // A withdrawn hour cannot be reinstated just because its span is valid.
        const chosen = picks.map(p => withDaypart(original, p));
        picks = chosen;
        const time = chosen.find(p => p.field === "time" && p.op === "SET");
        if (time && risk.required === "time") {
          const end = Number(time.span.split("_")[1]);
          if (/\d{1,2}(?:時|:00)|正午/.test(original.slice(end).normalize("NFKC"))) return ask();
        }
        // Re-parsing only the chosen fragments must not drop explicit axes.
        const raw = operandTurn(req, base, original);
        if (!raw) return ask();
        if (groundedCandidates(raw).some(spec =>
          !(spec.field === "baseline" && risk.required === "time" && !/比較|差|比べ|先週|普段/.test(original)) &&
          !(spec.field === "metric" && raw.candidate.metric === "hour" && time?.meaning === "hour") &&
          !chosen.some(p => p.field === spec.field && (spec.op !== "SET" || p.op === "SET")))) return ask();
      }
    } else {
      if (selection.ask || !Array.isArray(selection.picks)) return ask();
      picks = selection.picks as Picked[];
    }
    const reuse = direct && req.purpose === selection.purpose && sameOperands(req, base, original, picks);
    text = reuse ? original : selectedText(original, picks, selection.purpose);
    if (text !== original) {
      if (!reroute || !text) return ask();
      const selected = await reroute(text, base, directDeadline ?? signal);
      if (direct && req.task.areaIds && !selected.task.areaIds && picks.some(p => p.field === "place"))
        return ask();
      // Non-passage subjects (tram, weather, map and events) are conveyed
      // outside the eight extraction fields. Preserve their original wording
      // and verify the extracted conditions against the original projection.
      if (direct && (req.multi || req.eventQuery || ["tram", "weather", "map"].includes(req.task.view))) {
        if (selected.issue) return ask();
        // Retain the original subject only when both parses agree on every
        // specified condition. Never restore a withdrawn operand or location.
        const projectRequest = (r: Request) => ({
          candidate: project(r.task), ratio: r.ratio, slots: r.slots,
          need: r.mode === "component" ? "direct" : r.operation,
        });
        const raw = projectRequest(req), extracted = projectRequest(selected);
        if (conditionValue(raw, "place") !== conditionValue(extracted, "place") ||
            picks.some(p => p.op === "SET" && conditionValue(raw, p.field) !== conditionValue(extracted, p.field))) return ask();
        text = original;
      } else req = selected;
    }
    directDeadline?.throwIfAborted();
    if (req.issue) return { ...req, provider: direct ? "OpenAI Decisions" : "条件を確認" };
    req = { ...req, purpose: selection.purpose };
  }
  const input = turn.parse({
    version: 2, purpose: req.purpose, phase, text, base: project(base), candidate: project(req.task),
    history: [],
    need: req.issue ? "clarify" : req.mode === "component" ? "direct" : req.operation ?? "explain",
    slots: req.slots, ratio: req.ratio,
    ...(useConditions ? groundedOptions(req) : phase === "submit" && (req.issue ? automaticOptions(req)
      : { hint: "candidate", options: ["candidate", "unavailable"] })),
  });
  input.purpose ??= purposeForTurn(input);
  const deadline = directDeadline ?? AbortSignal.any([signal, AbortSignal.timeout(phase === "preview" ? 4500 : 16000)]);
  if (!rules && analysisData && import.meta.env.VITE_PUBLIC_SITE !== "true") {
    input.sample = await projectAnalysis(analysisData, input, req.task, deadline);
  }
  if (useConditions) input.conditions = groundedCandidates(input, req.pending);
  input.history = sessionHistory(log, input);
  if (useConditions) {
    const ask = { ...req, issue: "clarify", mode: "agent", operation: "clarify", task: base,
      question: "一度に指定する条件を減らして、もう一度聞いてください。", provider: direct ? "OpenAI Decisions" : "条件を確認" };
    if ((req.pending && req.pending !== input.history.at(-1)) ||
        new TextEncoder().encode(JSON.stringify(input)).length > maxTurnBytes) return ask;
    if (picks && (!confirmed(input, picks, original, req.pending) || (direct && !verifiedPlace(original, picks, input))))
      return { ...ask, comparison: undefined, question: "指定された条件を確認してください。" };
    onConditionInput?.(input);
    // Keep the original question and pending plan intact for a short follow-up.
    if (req.issue && !input.options) return { ...req, provider: "条件を確認" };
    if (input.conditions?.some(s => s.op === "UNKNOWN"))
      return { ...ask, question: "条件が読み取れませんでした。どの条件で集計しますか？" };
  }
  // Both operands have already been resolved locally from the validated selection and history.
  if (input.need === "direct" && (req.comparison || req.fixedArea)) return { ...req, provider: direct ? "OpenAI Decisions" : "集計条件を指定" };
  // A date-only command is equivalent to the calendar control. The app has already
  // checked availability, attributes and the projected map state at this point.
  if (input.need === "direct" && input.candidate.view === "when" &&
      dateOnly.test(input.text.normalize("NFKC").replace(/\s/g, ""))) {
    return { ...req, provider: direct ? "OpenAI Decisions" : "日付指定" };
  }
  const local = rules || direct ? localConditionReply(input) : undefined;
  // Arithmetic (including percentages and comparisons) uses read-only local
  // tools. Only validated explanation and recommendation requests leave the map.
  const delegate = rules && !direct && local?.choice === "analysis" && !local.completion &&
    (local.need === "explain" || local.need === "best");
  if (delegate) {
    input.analysisOnly = true;
    input.history = sessionHistory(log, input);
    if ((req.pending && req.pending !== input.history.at(-1)) ||
        new TextEncoder().encode(JSON.stringify(input)).length > maxTurnBytes)
      return { ...req, task: base, issue: "clarify", mode: "agent", operation: "clarify",
        question: "条件を短くして再度指定してください。", provider: "条件を確認" };
  }
  trace?.(delegate ? "analysis" : local ? "local" : "model");
  const reply = response.parse(local && !delegate ? local : await fetch(url, {
    method: "POST", headers, body: JSON.stringify(input), signal: deadline, redirect: "error", credentials: "omit",
  }).then(async result => {
    trace?.("http." + result.status);
    await requireReply(result, team, auth);
    return result.json();
  }));
  const { provider, choice, agent, tool, clarifyTime, metric, purpose, need, clarifyField } = reply;
  deadline.throwIfAborted();
  if (reply.analysis && (!input.sample || !agent || choice !== "analysis")) throw Error("Unexpected analysis");
  const conditionLabel = direct ? "OpenAI Decisions" : rules ? "端末で判定" : provider === "fixed" ? "固定応答" : "OpenAI Decisions";
  if (useConditions) {
    const ask = () => req.issue ? { ...req, provider: conditionLabel } : {
      ...req, mode: "agent", operation: "clarify", issue: "clarify", provider: conditionLabel, task: base,
      question: clarifyField === "time" ? "どの時間帯で集計しますか？" :
        clarifyField === "aggregation" ? "合計と1時間あたりの平均のどちらですか？" :
        "条件を確定できませんでした。どの条件で集計しますか？",
    };
    if (provider === "bedrock" || reply.metric || !reply.conditions) return ask();
    const applied = applyConditions(input, reply.conditions);
    if (!applied) return ask();
    req = { ...req, task: { ...req.task, metric: applied.metric } };
    if (reply.completion) {
      if (!req.issue || !input.options?.includes(reply.completion) || reply.purpose !== input.purpose ||
          reply.need !== "clarify" || reply.tool || reply.agent || reply.analysis) return ask();
      return { ...req, provider: conditionLabel, action: reply.completion };
    }
    if (req.issue || choice === "clarify") return ask();
  } else if (reply.conditions || reply.completion) throw Error("Unexpected conditions");
  if (provider === "bedrock") {
    const action = reply.action;
    if (!action || !input.options?.includes(action)) throw new Error("Unexpected resolution");
    if (action === "candidate") {
      const local = resolvePurpose(input, input.purpose);
      if (req.issue || local.need === "clarify" || local.need !== input.need || evidence(input).missing)
        throw new Error("Invalid candidate");
      return { ...req, provider: "Amazon Bedrock", assumption: "質問文と画面から読み取った条件で集計しました。",
        ...(local.need !== "direct" && { tool: expectedTool(local) }) };
    }
    if (!req.issue) return { ...req, provider: "Amazon Bedrock", issue: "unavailable",
      mode: "agent", operation: undefined, task: base };
    return { ...req, provider: "Amazon Bedrock", action };
  }
  // Select the operation again from the validated purpose and local operands.
  // An API version mismatch must not trigger a second paid request.
  if (reply.version !== 2 || !purpose || !need) throw new Error("Missing v2 decision");
  const resolved = resolvePurpose(input, purpose);
  if (need !== resolved.need || purpose !== resolved.purpose ||
      (choice === "clarify") !== (need === "clarify") ||
      (clarifyField && choice !== "clarify")) throw new Error("Inconsistent decision");
  const route = reconcile(resolved, choice);
  const { conflicts, time, canAggregate } = evidence(input);
  const proposed = { purpose, time: time.kind, aggregation: metric ?? "sum" as const };
  if (route !== "clarify" && (conflicts("purpose", proposed) ||
      (choice !== (need === "direct" ? input.candidate.view : "analysis") &&
        !(choice === "chart" && purpose === "read.series"))))
    throw new Error("Inconsistent decision");
  const analyze = phase === "submit" && route === "analysis";
  const expected = expectedTool(resolved);
  if ((metric && (!canAggregate || time.kind !== "range" || route === "analysis" || route === "clarify" ||
       conflicts("aggregation", proposed))) ||
      (clarifyTime && route !== "clarify") || analyze !== !!agent || analyze !== !!tool ||
      (tool && (tool.name !== expected.name || tool.operation !== expected.operation))) {
    throw new Error("Unexpected tool call");
  }
  const label = conditionLabel;
  if (input.sample && analyze) {
    if (!reply.analysis || reply.analysis.version !== (analysisData?.version ?? "local-synthetic"))
      throw Error("Stale analysis");
    const reads = verifyAnalysis(resolved, input.sample, reply.analysis);
    // A follow-up explanation keeps the comparison visible even when the
    // parser picked a generic chart for the same observations.
    const task = need === "explain" && base.view === "event"
      ? { ...req.task, view: "event" as const } : req.task;
    return { ...req, task, purpose, mode: "agent", operation: need, tool,
      provider: agent === "fixed" ? "Strands（固定応答）" : label + " · Strands",
      analysis: { focus: reply.analysis.focus, hourly: reads.hourly(),
        week: reply.analysis.reads.includes("week") ? reads.week() : [],
        usual: reply.analysis.reads.includes("usual") ? reads.usual() : [],
        context: reply.analysis.reads.includes("surroundings") ? reads.surroundings() : undefined } };
  }
  const selected = { ...req, purpose, provider: label + (!direct && agent && (!rules || delegate) ? agent === "bedrock" ? " · Bedrock" : " · 固定分析" : "") };
  if (route === "clarify") return req.issue ? selected : {
    ...selected, mode: "agent", operation: "clarify", issue: "clarify",
    question: clarifyTime ? "どの時刻を見ますか？ 例「12〜14時台の合計」「12時と14時の差」" :
      clarifyField === "aggregation" ? "時間帯の合計と1時間あたりの平均のどちらを見ますか？" :
      "何を調べますか？ 例「通過数」「前週との差」「時間ごとの推移」",
  };
  if (route === "analysis") return {
    ...selected, mode: "agent", operation: need, tool,
    ...(need === "hours" && { rate: purpose === "compare.rate" }),
  };
  return { ...selected, mode: "component", task: { ...req.task, metric: metric ?? req.task.metric, view: route } };
}
