import { assistRequest, suggestion } from "../../../../src/conversation/assist.js";
import type { PreviewAuthValue } from "../api/client.js";
import { requireReply, teamOrigin } from "./decision.js";

export async function requestSuggestion(auth: PreviewAuthValue, text: string, signal: AbortSignal) {
  const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
  if (!auth.token || auth.guest || auth.eventOpen || !origin || !teamOrigin.test(origin)) throw Error("Unavailable");
  const body = assistRequest.parse({ assist:true, phase:"submit", text });
  const response = await fetch(origin + "/conversation", {
    method:"POST", credentials:"omit", redirect:"error", cache:"no-store",
    headers: { authorization:"Bearer " + auth.token, "content-type":"application/json" },
    body:JSON.stringify(body), signal:AbortSignal.any([signal,AbortSignal.timeout(16000)]),
  });
  await requireReply(response,true,auth);
  const answer = suggestion.parse(await response.json());
  signal.throwIfAborted();
  return answer;
}
