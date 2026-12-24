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
  history: z.array(z.strictObject({
    input: z.union([z.strictObject({ type: z.literal("say"), text }), z.strictObject({ type: z.literal("map") })]),
    result: z.strictObject({ state, action: z.enum(["map","clarify","read","dates","chart","analysis","compare"]) }).optional(),
  })).max(8),
});
export type Dispatch = z.infer<typeof dispatchRequest>;
export const routeName = z.enum(["execute", "restore", "reuse", "interpret", "analyze", "clarify"]);
// The interpreter may only reference prior observations, never emit map values.
const index = z.int().min(0).max(7).optional();
export const references = z.strictObject({ place: index, date: index, time: index, age: index });
export const dispatchReply = z.strictObject({ route: routeName, refs: references.optional() })
  .refine(r => !r.refs || r.route === "interpret");
export type DispatchReply = z.infer<typeof dispatchReply>;

export async function dispatch(body: Dispatch,
  decide: (input: unknown, questions: typeof question[]) => Promise<Record<string, { choice: unknown }>>,
  interpret: (input: Pick<Dispatch, "history" | "text" | "base">) => Promise<unknown>) {
  const input = { history: body.history, base: body.base, text: body.text };
  const route = routeName.parse((await decide(input, [question])).route?.choice);
  if (route !== "interpret" || !body.history.some(h => h.result)) return { route };
  return { route, refs: references.parse(await interpret(input)) };
}
