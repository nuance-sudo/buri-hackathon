import { z } from "zod";
import { question } from "./direct/dispatch.mjs";

const hour = z.int().min(0).max(23);
const state = z.strictObject({
  sites: z.array(z.string().regex(/^(?:0[1-9]|1[0-9]|2[0-7]|area:[12])$/)).min(1).max(2),
  date: z.iso.date(), age: z.int().min(0).max(9).nullable(), forecast: z.boolean(),
  metric: z.enum(["hour", "sum", "mean", "peak", "pair"]), window: z.array(hour).min(1).max(2),
});
const text = z.string().min(1).max(600).refine(s => s.trim().length > 0);
export const dispatchRequest = z.strictObject({
  dispatch: z.literal(true), phase: z.literal("submit"), text, base: state,
  // Only references into the authenticated turn, never client-supplied prompts.
  compareWith: z.array(z.int().min(0).max(6)).min(2).max(7).optional(),
  history: z.array(z.strictObject({
    input: z.union([z.strictObject({ type: z.literal("say"), text }), z.strictObject({ type: z.literal("map") })]),
    result: z.strictObject({ state, action: z.enum(["map","clarify","read","dates","chart","analysis","compare"]) }).optional(),
  })).max(8),
}).refine(({ compareWith, history, base }) => !compareWith || (
  new Set(compareWith).size === compareWith.length && base.sites.length === 1 && !base.forecast &&
  compareWith.every(i => {
    const row = history[i]?.result;
    const p = row?.state;
    return i < history.length - 1 && row && ["read", "chart"].includes(row.action) &&
      p && !p.forecast && p.sites.length === 1 && !p.sites[0].startsWith("area:") &&
      p.sites[0] !== base.sites[0] && p.date === base.date && p.age === base.age &&
      p.metric === base.metric && p.window.join() === base.window.join();
  })
));
export type Dispatch = z.infer<typeof dispatchRequest>;
export const routeName = z.enum(["execute", "restore", "reuse", "interpret", "analyze", "clarify"]);
// The interpreter may only reference prior observations, never emit map values.
const index = z.int().min(0).max(7).optional();
export const references = z.strictObject({ place: index, date: index, time: index, age: index });
export const dispatchReply = z.strictObject({ route: routeName, refs: references.optional(), reinterpreted: z.literal(true).optional() })
  .refine(r => !r.refs || r.route === "interpret");
export type DispatchReply = z.infer<typeof dispatchReply>;

export type Decide = (input: unknown, questions: typeof question[]) => Promise<Record<string, { choice: unknown }>>;

export async function dispatch(body: Dispatch, decide: Decide,
  interpret: (input: Pick<Dispatch, "history" | "text" | "base">) => Promise<unknown>) {
  const input = { history: body.history, base: body.base, text: body.text };
  if (body.compareWith) {
    const choices = body.compareWith.map(i => ({
      value: "compare_" + i, description: "現在地点と history[" + i + "] の地点を同じ条件で比較",
    }));
    choices.push({ value: "none", description: "参照先を特定できない、または該当なし" });
    const result = await decide(input, [{ type: "choice", name: "operand", choices,
      instructions: "発話の参照先を履歴から特定できる場合のみ選択する。複数が同程度に妥当なら none。" }]);
    const selected = result.operand?.choice;
    let place = body.compareWith.find(i => selected === "compare_" + i);
    if (selected === "none") {
      const refs = references.parse(await interpret(input));
      if (Object.keys(refs).length === 1 && refs.place != null && body.compareWith.includes(refs.place))
        place = refs.place;
    }
    const source = selected === "none" ? { reinterpreted: true as const } : {};
    return place == null ? { route: "clarify" as const, ...source } : { route: "interpret" as const, refs: { place }, ...source };
  }
  const route = routeName.parse((await decide(input, [question])).route?.choice);
  if (route !== "interpret" || !body.history.some(h => h.result)) return { route };
  return { route, refs: references.parse(await interpret(input)) };
}
