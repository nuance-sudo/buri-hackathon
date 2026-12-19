import { apiUrl } from "../api/url.js";
import { expectedTool, reconcile, response, selection, turn } from "../../../../src/conversation/contract.js";
import type { Selection, Turn } from "../../../../src/conversation/contract.js";
import type { Location } from "../../../../src/contracts/models.js";

type Plan = Omit<Selection, "places" | "zoom" | "area"> & { places: Location[]; zoom?: number; area?: string | null };
type Request = {
  mode: "agent" | "component"; task: Plan; issue?: string; operation?: string;
  slots?: number[]; ratio?: number;
};
type Entry = { query: string; answer: { title?: string; body?: string } };

function project(plan: Plan) {
  const { view, places, date, hour, from, to, age, metric, area, all, zoom } = plan;
  return selection.parse({ view, places: places.map(p => p.locationId), date, hour, from, to,
    age, metric, area: area ?? null, all, zoom: zoom ?? 0 });
}

export function assertPlan(plan: Plan, sites: Location[]) {
  const valid = project(plan);
  if (valid.view === "help" || plan.places.some(p => !sites.includes(p))) throw new Error("Invalid map selection");
}

export async function resolveTurn({ text, base, log, req, phase, signal }: {
  text: string; base: Plan; log: Entry[]; req: Request; phase: Turn["phase"]; signal: AbortSignal;
}) {
  const previous = log.at(-1)?.answer;
  const input = turn.parse({
    phase, text, base: project(base), candidate: project(req.task),
    history: log.slice(-2).map(item => item.query.slice(0, 600)),
    previous: [previous?.title, previous?.body].filter(Boolean).join(" ").slice(0, 240),
    need: req.issue ? "clarify" : req.mode === "component" ? "direct" : req.operation ?? "explain",
    slots: req.slots, ratio: req.ratio,
  });
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(phase === "preview" ? 4500 : 16000)]);
  const result = await fetch(apiUrl("conversation"), {
    method: "POST", headers: { "content-type": "application/json" },
    body: JSON.stringify(input), signal: deadline, redirect: "error", credentials: "omit",
  });
  if (!result.ok) throw new Error("Conversation unavailable");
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
