import type { Layout, LayoutRequest } from "../../../../src/conversation/assist-b.js";
import { redact, type TestStep } from "../../../../src/conversation/test-log.js";
import type { ChooseLayout } from "./use-assist-layout.js";

type Step = Omit<TestStep, "before" | "after">;

// A validated caption can still quote a name from an unfinished draft.
// Mask overlapping runs of three or more letters/digits in the log only.
function captionForLog(input: string, caption: string) {
  const compact = (s: string) => s.normalize("NFKC").replace(/[^\p{L}\p{N}]/gu, "");
  const source = compact(input);
  const letters = Array.from(compact(caption));
  if (letters.length && source.includes(letters.join(""))) return "[非表示]";
  const chars = Array.from(caption.normalize("NFKC"));
  const indices = chars.flatMap((char, i) => compact(char) ? [i] : []);
  let masked = false;
  for (let i = 2; i < letters.length; i++) {
    if (!source.includes(letters.slice(i - 2, i + 1).join(""))) continue;
    chars.fill("[非表示]", indices[i - 2], indices[i] + 1);
    masked = true;
  }
  return masked ? chars.join("").replace(/(?:\[非表示\])+/g, "[非表示]") : caption;
}

function responseStep(request: LayoutRequest, reply: Layout): Step {
  const routes = [
    "card:" + reply.card,
    "readiness:" + reply.readiness,
    "showLocation:" + reply.showLocation,
    "showCalendar:" + reply.showCalendar,
    "showTime:" + reply.showTime,
    "showAge:" + reply.showAge,
    "showGender:" + reply.showGender,
    "multiDay:" + reply.multiDay,
  ];
  if (reply.answerability) routes.push("answerability:" + reply.answerability);

  const generation = reply.generation;
  if (!generation) {
    routes.push("generation:none");
    return { kind: "submit", provider: "Decisions", routes };
  }
  if ("error" in generation) {
    routes.push("generation:" + generation.error);
    return { kind: "error", provider: "Decisions", issue: generation.error, routes };
  }
  const { plan } = generation;
  routes.push("generation:plan", "operation:" + plan.operation, "view:" + plan.view,
    "threshold:" + plan.threshold);
  return { kind: "submit", provider: "Decisions+Responses", answer: captionForLog(request.text, plan.text), routes };
}

export async function traceLayout(
  request: LayoutRequest,
  signal: AbortSignal,
  send: ChooseLayout,
  record: (step: Step) => void,
): Promise<Layout> {
  const start = performance.now();
  function save(step: Step) {
    try {
      record({
        ...step,
        ...(step.kind === "submit" ? { question: redact(request.text) } : {}),
        operation: "assist.layout",
        elapsedMs: Math.round(performance.now() - start),
        routes: ["current:" + request.current, "multiple:" + request.multiple, ...(step.routes ?? [])],
      });
    } catch {
      // Recording is optional and must not affect the layout request.
    }
  }

  let reply: Layout;
  try {
    reply = await send(request, signal);
  } catch (error) {
    save(signal.aborted ? { kind: "cancel" } : { kind: "error", issue: "request" });
    throw error;
  }
  save(signal.aborted ? { kind: "cancel" } : responseStep(request, reply));
  return reply;
}
