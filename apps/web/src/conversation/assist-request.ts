import { parseLayoutReply, layoutRequest, type LayoutRequest } from "../../../../src/conversation/assist-b.js";
import { eventInquiryRequest, eventInquiryReply } from "../../../../src/conversation/event-inquiry.js";
import type { PreviewAuthValue } from "../api/client.js";
import { requireReply, teamOrigin } from "./decision.js";

async function post(auth: PreviewAuthValue, body: unknown, signal: AbortSignal) {
  const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
  if (!auth.token || auth.guest || auth.eventOpen || !origin || !teamOrigin.test(origin)) throw Error("Unavailable");
  const response = await fetch(origin + "/conversation", {
    method:"POST", credentials:"omit", redirect:"error", cache:"no-store",
    headers: { authorization:"Bearer " + auth.token, "content-type":"application/json" },
    body:JSON.stringify(body), signal:AbortSignal.any([signal,AbortSignal.timeout(16000)]),
  });
  await requireReply(response,true,auth);
  const answer: unknown = await response.json();
  signal.throwIfAborted();
  return answer;
}

export async function requestLayout(auth: PreviewAuthValue, request: LayoutRequest, signal: AbortSignal) {
  return parseLayoutReply(request,await post(auth,layoutRequest.parse(request),signal));
}

export async function requestEventIntent(auth: PreviewAuthValue, text: string, signal: AbortSignal) {
  const body = eventInquiryRequest.parse({ eventInquiry: true, phase: "submit", text });
  return eventInquiryReply.parse(await post(auth, body, signal)).intent;
}
