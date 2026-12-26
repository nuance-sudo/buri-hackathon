// Evaluate the same opt-in question used by the conversation endpoint.
import { answerability, chooseLayout } from "../../../dist/conversation/assist-b.js";

export const labels = answerability.options;

export async function chooseNine(request, decide) {
  const {answerability: route, ...layout} = await chooseLayout({...request, answerability:true}, decide);
  return {layout, route};
}

// Only describe the next action. No generative model or map mutation here.
// "direct" never bypasses the original UI's validation.
export function action({layout,route}) {
  if (layout.readiness === "partial") return "wait";
  if (route === "unsupported" || layout.readiness === "unsupported") return "explainLimit";
  if (route === "reasoning") return "considerLLM";
  if (route === "clarify" || layout.readiness !== "ready" || layout.card === "none" ||
      Object.values(layout).includes("ask")) return "confirm";
  return "checkLayout";
}
