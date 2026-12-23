import { confirmed, selectedText, type Picked } from "./span-trial.js";
import { verifyAnalysis } from "../../../../src/conversation/analysis.js";
import { projectAnalysis } from "./analysis-sample.js";
import type { DemoData } from "./snapshot.js";
import type { Comparison } from "./period-answer.js";
import { automaticOptions, groundedOptions } from "./automatic.js";
import { groundedCandidates } from "./candidates.js";
import { applyConditions } from "../../../../src/conversation/conditions.js";
import { apiUrl } from "../api/url.js";
import { expectedTool, maxTurnBytes, purposeForTurn, reconcile, resolvePurpose, response, selection, turn } from "../../../../src/conversation/contract.js";
import { evidence } from "../../../../src/conversation/review.js";
import type { Purpose, Selection, Turn } from "../../../../src/conversation/contract.js";
import type { Location } from "../../../../src/contracts/models.js";

type Plan = Omit<Selection, "places" | "zoom" | "area"> & { places: Location[]; zoom?: number; area?: string | null };
type Request = {
  mode: "agent" | "component"; task: Plan; issue?: string; operation?: string;
  purpose?: Purpose; rate?: boolean; pending?: string;
  slots?: number[]; ratio?: number; comparison?: Comparison; fixedArea?: boolean;
};
type Entry = { query: string; manual?: boolean; issue?: string };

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
const teamOrigin = /^https:\/\/(?:[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com|[a-z0-9]+\.[a-z0-9]+\.lambda-web\.ap-northeast-1\.on\.aws)$/;

function project(plan: Plan) {
  const { view, places, date, hour, from, to, age, metric, area, all, zoom } = plan;
  return selection.parse({ view, forecast: plan.forecast, places: places.map(p => p.locationId), date, hour, from, to,
    age, metric, baseline: plan.baseline ?? undefined, slots: plan.baseline === "pair" ? plan.slots : undefined,
    areaIds: plan.areaIds, area: area ?? null, all, zoom: zoom ?? 0 });
}

export function assertPlan(plan: Plan, sites: Location[]) {
  const valid = project(plan);
  if (valid.view === "help" || plan.places.some(p => !sites.includes(p))) throw new Error("Invalid map selection");
}

export async function resolveTurn({ text, base, log, req, phase, signal, auth, analysisData,
  conditionsEnabled = import.meta.env.VITE_CONVERSATION_CONDITIONS === "true", onConditionInput, reroute, spanTrial }: {
  reroute?: (text: string, base: Plan, signal: AbortSignal) => Promise<Request>; spanTrial?: boolean;
  text: string; base: Plan; log: Entry[]; req: Request; phase: Turn["phase"]; signal: AbortSignal;
  auth?: Auth; analysisData?: DemoData; conditionsEnabled?: boolean; onConditionInput?: (input: Turn) => void;
}) {
  const team = import.meta.env.VITE_TEAM_PREVIEW === "true" || import.meta.env.VITE_PUBLIC_SITE === "true";
  let url = apiUrl("conversation");
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (team) {
    const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
    if ((!auth?.guest && !auth?.token) || !origin || !teamOrigin.test(origin)) throw new Error("Conversation unavailable");
    url = apiUrl(auth.guest ? "event/conversation" : "conversation", {}, origin);
    if (!auth.guest) headers.authorization = `Bearer ${auth.token}`;
  }
  const useConditions = conditionsEnabled && phase === "submit";
  const original = text;
  let picks: Picked[] | undefined;
  const b = spanTrial ?? (import.meta.env.VITE_EXTRACTION_TRIAL === "true" &&
    (globalThis as { __spanTrial?: boolean }).__spanTrial);
  if (!team && useConditions && b) {
    const ask = () => ({ task: base, mode: "agent", issue: "clarify", operation: "clarify",
      provider: "条件を確認", question: "条件を確定できませんでした。どの条件で集計しますか？" });
    const body = JSON.stringify({ phase, text, base: project(base), pending: req.pending,
      history: log.filter((e, i) => !e.manual && (!e.issue || i === log.length - 1)).map(e => e.query).slice(-3) });
    if (new TextEncoder().encode(body).length > maxTurnBytes) return ask();
    const result = await fetch("./extraction", { method: "POST", headers, body, signal, credentials: "omit", redirect: "error" });
    if (!result.ok) throw Error("Extraction unavailable");
    const selection = await result.json();
    if (selection.ask || !Array.isArray(selection.picks)) return ask();
    picks = selection.picks as Picked[];
    text = selectedText(original, picks, selection.purpose);
    if (text !== original) {
      if (!reroute || !text) return ask();
      req = await reroute(text, base, signal);
    }
    if (req.issue) return { ...req, provider: "条件を確認" };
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
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(phase === "preview" ? 4500 : 16000)]);
  if (analysisData && import.meta.env.VITE_PUBLIC_SITE !== "true") {
    input.sample = await projectAnalysis(analysisData, input, req.task, deadline);
  }
  if (useConditions) input.conditions = groundedCandidates(input, req.pending);
  input.history = sessionHistory(log, input);
  if (useConditions) {
    const ask = { ...req, issue: "clarify", mode: "agent", operation: "clarify", task: base,
      question: "一度に指定する条件を減らして、もう一度聞いてください。", provider: "条件を確認" };
    if ((req.pending && req.pending !== input.history.at(-1)) ||
        new TextEncoder().encode(JSON.stringify(input)).length > maxTurnBytes) return ask;
    if (picks && !confirmed(input, picks, original, req.pending))
      return { ...ask, comparison: undefined, question: "指定された条件を確認してください。" };
    onConditionInput?.(input);
    // Keep the original question and pending plan intact for a short follow-up.
    if (req.issue && !input.options) return { ...req, provider: "条件を確認" };
    if (input.conditions?.some(s => s.op === "UNKNOWN"))
      return { ...ask, question: "条件が読み取れませんでした。どの条件で集計しますか？" };
  }
  // Both operands have already been resolved locally from the validated selection and history.
  if (input.need === "direct" && (req.comparison || req.fixedArea)) return { ...req, provider: "集計条件を指定" };
  // A date-only command is equivalent to the calendar control. The app has already
  // checked availability, attributes and the projected map state at this point.
  const dateOnly = /^(?:最新|直近|一昨日|昨日|今日|本日|明日|明後日|(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2}|(?:\d{4}\/)?\d{1,2}\/\d{1,2})(?:の?(?:実測|実績|予測))?(?:に戻って|にして|を見せて|を表示して|を表示|は)?[?。]?$/;
  if (input.need === "direct" && input.candidate.view === "when" &&
      dateOnly.test(input.text.normalize("NFKC").replace(/\s/g, ""))) {
    return { ...req, provider: "日付指定" };
  }
  const result = await fetch(url, {
    method: "POST", headers,
    body: JSON.stringify(input), signal: deadline, redirect: "error", credentials: "omit",
  });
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
  const reply = response.parse(await result.json());
  const { provider, choice, agent, tool, clarifyTime, metric, purpose, need, clarifyField } = reply;
  deadline.throwIfAborted();
  if (reply.analysis && (!input.sample || !agent || choice !== "analysis")) throw Error("Unexpected analysis");
  const conditionLabel = provider === "fixed" ? "固定応答" : "OpenAI Decisions";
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
  const selected = { ...req, purpose, provider: label + (agent ? agent === "bedrock" ? " · Bedrock" : " · 固定分析" : "") };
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
