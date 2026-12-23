import { z } from "zod";
import { selection } from "./contract.js";
import { candidates } from "./direct/candidates.mjs";
import { extractDirect, InvalidDirectAnswer } from "./direct/direct-spans.mjs";
import { type purposeQuestion } from "./models.js";

export const directRequest = z.strictObject({
  directSpans: z.literal(true),
  phase: z.literal("submit"),
  text: z.string().min(1).max(600).refine(text => text.trim().length > 0),
  base: selection,
  history: z.array(z.string().max(600)).max(3),
  pending: z.string().max(600).optional(),
});

type DirectInput = z.infer<typeof directRequest>;
type Question = ReturnType<typeof purposeQuestion>;

// The dictionary is shared and may still be loading on a cold start. Respect
// each HTTP deadline regardless of whether the filesystem work has finished.
async function untilAbort<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  signal.throwIfAborted();
  let onAbort: () => void;
  try {
    return await Promise.race([promise, new Promise<never>((_, reject) => {
      onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
    })]);
  } finally {
    signal.removeEventListener("abort", onAbort!);
  }
}

export async function directReply(body: DirectInput, signal: AbortSignal, purpose: Question,
  decide: (input: unknown, questions: Question[]) => Promise<unknown>) {
  const { directSpans: _directSpans, ...input } = body;
  signal.throwIfAborted();
  const { sentences, words } = await untilAbort(candidates(input.text), signal);
  const event = { first: {}, candidates: words.map(word => word.id) };
  try {
    const selected = await extractDirect(input, event, { sentences, words, purpose, decide });
    signal.throwIfAborted();
    return selected;
  } catch (error) {
    if (error instanceof InvalidDirectAnswer ||
        (error instanceof RangeError && ["choiceLimit", "bodyLimit"].includes(error.message))) return { ask: true };
    throw error;
  }
}
