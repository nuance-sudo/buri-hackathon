import { useEffect, useRef, useState } from "react";
import { redact, testDurationMs, testLimit, testLogRequest, type TestLogRequest, type TestStep, type TestLogLimitReason } from "../../../../src/conversation/test-log.js";
import type { PreviewAuthValue } from "../api/client.js";
import { project, allowedTeamOrigin } from "./decision.js";
import type { SharedSelection } from "./selection-state.js";

class TestLogLimitError extends Error {
  constructor(readonly reason: TestLogLimitReason) { super("Test log unavailable"); }
}

type Session = { id: string; startedAt: number };
type State = { status: "idle" | "starting" | "active" | "stopping" | "stopped" | "failed";
  id?: string; saved: number; pending: number; marked: boolean; reason?: TestLogLimitReason };
const initial: State = { status: "idle", saved: 0, pending: 0, marked: false };

export async function sendTestLog(request: TestLogRequest, token: string) {
  const origin = import.meta.env.VITE_CONVERSATION_ORIGIN;
  if (!token || !origin || !allowedTeamOrigin(origin)) throw Error("Test log unavailable");
  const response = await fetch(origin + "/test-log", {
    method: "POST", credentials: "omit", redirect: "error", cache: "no-store",
    headers: { authorization: "Bearer " + token, "content-type": "application/json" },
    body: JSON.stringify(testLogRequest.parse(request)), signal: AbortSignal.timeout(7000),
  });
  if (!response.ok) {
    if (request.action === "start" && response.status === 409) {
      const body = await response.json().catch(() => null);
      if (body?.reason === "global_daily_limit" || body?.reason === "user_daily_limit")
        throw new TestLogLimitError(body.reason);
    }
    throw Error("Test log unavailable");
  }
  const result = await response.json();
  if (!/^[a-f0-9]{12}$/.test(result.id) || !Number.isSafeInteger(result.startedAt) ||
      (request.action !== "start" && (result.id !== request.id || result.startedAt !== request.startedAt)))
    throw Error("Unexpected test log reply");
  return { id: result.id, startedAt: result.startedAt } as Session;
}

// One queue per mounted conversation. A failed write halts only tracing, never the map.
export function createRecorder(send: (request: TestLogRequest) => Promise<Session>, update: (value: State) => void) {
  let state = initial;
  let session: Session;
  let queue = Promise.resolve();
  let timer: ReturnType<typeof setTimeout>;
  function publish(patch: Partial<State>) {
    state = { ...state, ...patch };
    update(state);
  }
  function fail(err?: unknown) {
    clearTimeout(timer);
    const reason = err instanceof TestLogLimitError ? err.reason : undefined;
    publish(reason ? { status: "failed", reason } : { status: "failed" });
  }
  function schedule(work: () => Promise<void>) {
    queue = queue.then(() => state.status === "failed" || state.status === "idle" ? undefined : work()).catch(fail);
  }
  const running = () => state.status === "active" || state.status === "starting";
  function start() {
    publish({ status: "active" });
  }
  function openSession() {
    publish({ status: "starting" });
    timer = setTimeout(stop, testDurationMs);
    schedule(async () => {
      session = await send({ action: "start" });
      publish({ id: session.id, status: running() ? "active" : "stopping" });
    });
  }
  function stop() {
    if (!running()) return;
    clearTimeout(timer);
    if (!state.id && !state.pending) return publish({ status: "stopped" });
    publish({ status: "stopping" });
    schedule(async () => {
      await send({ action: "stop", ...session });
      publish({ status: "stopped" });
    });
  }
  function append(payload: TestStep | { kind: "mark"; target: number }) {
    if (!running()) return;
    if (!state.id && !state.pending) openSession();
    const seq = state.saved + state.pending + 1;
    publish({ pending: state.pending + 1, marked: payload.kind === "mark" });
    schedule(async () => {
      await send({ action: "append", ...session, seq, payload });
      publish({ saved: seq, pending: state.pending - 1 });
    });
    if (seq >= testLimit) stop();
  }
  function record(before: SharedSelection, after: SharedSelection, step: Omit<TestStep, "before" | "after">) {
    if (!running()) return;
    try {
      append({ ...step, question: step.question && redact(step.question).slice(0, 600),
        answer: step.answer && redact(step.answer).slice(0, 600),
        before: project(before), after: project(after), version: before.version });
    } catch { fail(); }
  }
  function mark() {
    const target = state.saved + state.pending;
    if (target && !state.marked) append({ kind: "mark", target });
  }
  return { start, stop, record, mark };
}

const disabledKey = "kanburi-trace-disabled";
function optedOut() {
  try { return sessionStorage.getItem(disabledKey) === "1"; } catch { return false; }
}

export function useTestRecorder(auth: PreviewAuthValue | null, open: boolean) {
  const enabled = import.meta.env.VITE_PUBLIC_SITE === "true" && import.meta.env.VITE_CONVERSATION_TRACE === "true" &&
    !!auth?.token && !auth.guest && !auth.eventOpen;
  const [state, setState] = useState(initial);
  const recorder = useRef<ReturnType<typeof createRecorder> | null>(null);
  const token = useRef("");
  // A pin can open the panel and commit a selection in the same event.
  function start() {
    if (enabled && !recorder.current && !optedOut()) {
      token.current = auth!.token;
      const current = createRecorder(body => sendTestLog(body, token.current), next => {
        if (recorder.current === current) setState(next);
      });
      recorder.current = current;
      current.start();
    }
  }
  useEffect(() => {
    token.current = enabled ? auth!.token : "";
    if (open) start();
    if (!enabled) recorder.current?.stop();
  }, [enabled, open, auth?.token]);
  useEffect(() => () => {
    recorder.current?.stop();
    recorder.current = null;
  }, []);
  return {
    start,
    controls: { state, stop: () => {
      try { sessionStorage.setItem(disabledKey, "1"); } catch { /* The in-memory stop still applies. */ }
      recorder.current?.stop();
    }, mark: () => recorder.current?.mark(),
      dismiss: () => setState(initial) },
    record: (...args: Parameters<ReturnType<typeof createRecorder>["record"]>) => recorder.current?.record(...args),
  };
}
