import type { Comparison } from "./period-answer.js";
import { apiUrl } from "../api/url.js";
import { expectedTool, reconcile, response, selection, turn } from "../../../../src/conversation/contract.js";
import type { Selection, Turn } from "../../../../src/conversation/contract.js";
import type { Location } from "../../../../src/contracts/models.js";

type Plan = Omit<Selection, "places" | "zoom" | "area"> & { places: Location[]; zoom?: number; area?: string | null };
type Request = {
  mode: "agent" | "component"; task: Plan; issue?: string; operation?: string;
  slots?: number[]; ratio?: number; comparison?: Comparison; fixedArea?: boolean;
};
type Entry = { query: string; manual?: boolean };
type Auth = { guest?: boolean; token: string; onUnauthorized: () => void } | null;

// VITE_CONVERSATION_ORIGIN is fixed when the team bundle is built. Keep the previous API for rollback.
const teamOrigin = /^https:\/\/(?:[a-z0-9]+\.execute-api\.ap-northeast-1\.amazonaws\.com|[a-z0-9]+\.[a-z0-9]+\.lambda-web\.ap-northeast-1\.on\.aws)$/;

function project(plan: Plan) {
  const { view, places, date, hour, from, to, age, metric, area, all, zoom } = plan;
  return selection.parse({ view, forecast: plan.forecast, places: places.map(p => p.locationId), date, hour, from, to,
    age, metric, areaIds: plan.areaIds, area: area ?? null, all, zoom: zoom ?? 0 });
}

export function assertPlan(plan: Plan, sites: Location[]) {
  const valid = project(plan);
  if (valid.view === "help" || plan.places.some(p => !sites.includes(p))) throw new Error("Invalid map selection");
}

export async function resolveTurn({ text, base, log, req, phase, signal, auth }: {
  text: string; base: Plan; log: Entry[]; req: Request; phase: Turn["phase"]; signal: AbortSignal;
  auth?: Auth;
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
  const input = turn.parse({
    phase, text, base: project(base), candidate: project(req.task),
    history: log.filter(item => !item.manual).slice(-2).map(item => item.query.slice(0, 600)),
    need: req.issue ? "clarify" : req.mode === "component" ? "direct" : req.operation ?? "explain",
    slots: req.slots, ratio: req.ratio,
  });
  // Both operands have already been resolved locally from the validated selection and history.
  if (input.need === "direct" && (req.comparison || req.fixedArea)) return { ...req, provider: "集計条件を指定" };
  // A date-only command is equivalent to the calendar control. The app has already
  // checked availability, attributes and the projected map state at this point.
  const dateOnly = /^(?:最新|直近|一昨日|昨日|今日|本日|明日|明後日|(?:\d{4}年)?\d{1,2}月\d{1,2}日|\d{4}-\d{1,2}-\d{1,2}|(?:\d{4}\/)?\d{1,2}\/\d{1,2})(?:の?(?:実測|実績|予測))?(?:に戻って|にして|を見せて|を表示して|を表示|は)?[?。]?$/;
  if (input.need === "direct" && input.candidate.view === "when" &&
      dateOnly.test(input.text.normalize("NFKC").replace(/\s/g, ""))) {
    return { ...req, provider: "日付指定" };
  }
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(phase === "preview" ? 4500 : 16000)]);
  const result = await fetch(url, {
    method: "POST", headers,
    body: JSON.stringify(input), signal: deadline, redirect: "error", credentials: "omit",
  });
  if (!result.ok) {
    if (team && result.status === 401) auth?.onUnauthorized();
    const error = new Error("Conversation unavailable");
    if (team && result.status === 429) {
      const body = await result.json().catch(() => null);
      if (body?.code === "DAILY_USER_LIMIT") error.name = "DailyLimit";
    }
    if (team && result.status === 410) error.name = "TrialEnded";
    throw error;
  }
  const { provider, choice, agent, tool, clarifyTime, metric } = response.parse(await result.json());
  deadline.throwIfAborted();
  const route = reconcile(input, choice);
  const analyze = phase === "submit" && route === "analysis";
  const expected = expectedTool(input);
  if ((metric && (!["sum", "mean"].includes(input.candidate.metric) || route === "analysis" ||
       (/合計|平均|総数|累計/.test(text) && metric !== input.candidate.metric))) ||
      (clarifyTime && route !== "clarify") || analyze !== !!agent || analyze !== !!tool ||
      (tool && (tool.name !== expected.name || tool.operation !== expected.operation))) {
    throw new Error("Unexpected tool call");
  }
  const label = provider === "fixed" ? "固定応答" : "OpenAI Decisions";
  const selected = { ...req, provider: label + (agent ? agent === "bedrock" ? " · Bedrock" : " · 固定分析" : "") };
  if (route === "clarify") return req.issue ? selected : {
    ...selected, mode: "agent", operation: "clarify", issue: "clarify",
    question: clarifyTime ? "どの時刻を見ますか？ 例「12〜14時台の合計」「12時と14時の差」" : "どの地点や時間帯を、どのように比べますか？",
  };
  if (route === "analysis") return { ...selected, mode: "agent", tool };
  return { ...selected, task: { ...req.task, metric: metric ?? req.task.metric, view: route } };
}
