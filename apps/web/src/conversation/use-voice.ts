import { useLayoutEffect, useRef, useState } from "react";
import { cameraNames } from "../../../../src/conversation/assist.js";
import { normalizeSpeech } from "./voice-normalize.js";

type Phase = "loading" | "permission" | "listening" | "finishing";
type Session = { cancel(): void; finish(): void };
const noSpeech = "声を聞き取れませんでした。もう一度お試しください。";

export function useVoice(revision: number, commit: (text: string) => void) {
  const [phase, setPhase] = useState<Phase>();
  const [partial, setPartial] = useState("");
  const [error, setError] = useState("");
  const current = useRef<Session | null>(null);
  const warm = useRef<Worker | null>(null);
  const expiry = useRef(0);
  const latest = useRef(commit);
  useLayoutEffect(() => { latest.current = commit; });
  useLayoutEffect(() => {
    setError("");
    return () => current.current?.cancel();
  }, [revision]);
  useLayoutEffect(() => {
    const hide = () => { if (document.hidden) current.current?.cancel(); };
    document.addEventListener("visibilitychange", hide);
    return () => {
      document.removeEventListener("visibilitychange", hide);
      current.current?.cancel();
      clearTimeout(expiry.current);
      warm.current?.terminate();
      warm.current = null;
    };
  }, []);

  function start() {
    if (current.current) return;
    setError("");
    if (!window.crossOriginIsolated || !navigator.mediaDevices?.getUserMedia || !window.AudioWorkletNode) {
      setError("この環境では音声入力を利用できません。文字で入力してください。");
      return;
    }
    let audio: AudioContext | undefined, mic: MediaStream | undefined;
    let capture: AudioWorkletNode | undefined, worker: Worker | undefined;
    let timer = 0, stopping = false, heard = false, quiet = 0;
    const pending: Float32Array[] = [];
    const session: Session = { cancel: () => dispose(), finish };
    current.current = session;
    const active = () => current.current === session;

    function releaseMic() {
      if (capture) {
        capture.port.onmessage = null;
        capture.disconnect();
        capture.port.close();
      }
      mic?.getTracks().forEach(track => track.stop());
      if (audio && audio.state !== "closed") void audio.close();
      audio = undefined;
    }
    function dispose(message = "") {
      if (!active()) return;
      current.current = null;
      clearTimeout(timer);
      worker?.terminate();
      releaseMic();
      setPhase(undefined);
      setPartial("");
      setError(message);
    }
    function finish() {
      if (!active() || stopping || !capture) return;
      stopping = true;
      setPhase("finishing");
      clearTimeout(timer);
      timer = window.setTimeout(() => dispose("認識がタイムアウトしました。"), 15000);
      capture.port.postMessage("flush");
    }
    function feed({data}: MessageEvent<Float32Array | null>) {
      if (!active()) return;
      if (!data) {
        releaseMic();
        if (!heard) return dispose(noSpeech);
        // Keep only a short tail. Longer trailing silence may finalize an unboosted segment.
        if (pending.length) worker!.postMessage(pending[0]);
        worker!.postMessage({finish: true});
        return;
      }
      const rms = Math.sqrt(data.reduce((sum, sample) => sum + sample * sample, 0) / data.length);
      if (rms < 0.009) {
        pending.push(data);
        if (!heard && pending.length > 2) pending.shift();
        if (heard && ++quiet >= 10) finish();
        return;
      }
      heard = true;
      quiet = 0;
      for (const chunk of pending.splice(0)) worker!.postMessage(chunk);
      worker!.postMessage(data);
    }
    async function listen() {
      setPhase("permission");
      try {
        const device = await navigator.mediaDevices.getUserMedia({audio: {channelCount: 1, noiseSuppression: true}});
        if (!active()) return device.getTracks().forEach(track => track.stop());
        mic = device;
        const ctx = audio!;
        await ctx.audioWorklet.addModule("./assets/voice-capture.js");
        if (!active()) return;
        capture = new AudioWorkletNode(ctx, "voice-capture");
        capture.port.onmessage = feed;
        capture.onprocessorerror = () => dispose("マイクの処理に失敗しました。");
        device.getAudioTracks()[0].onended = () => dispose("マイクが切断されました。");
        ctx.createMediaStreamSource(device).connect(capture).connect(ctx.destination);
        setPhase("listening");
        clearTimeout(timer);
        timer = window.setTimeout(finish, 20000);
      } catch (e) {
        dispose(e instanceof DOMException && e.name === "NotAllowedError"
          ? "マイクの使用を許可してください。" : "マイクを起動できませんでした。");
      }
    }
    const fail = () => dispose("音声認識を開始できませんでした。文字で入力してください。");
    setPhase("loading");
    timer = window.setTimeout(fail, 90000);
    try {
      audio = new AudioContext({sampleRate: 16000});
      void audio.resume().catch(fail);
      clearTimeout(expiry.current);
      worker = warm.current ?? new Worker("./assets/voice-recognizer.js", {type:"module"});
      warm.current = null;
      worker.onerror = fail;
      worker.onmessage = ({data}) => {
        if (!active()) return;
        if (data.error) return fail();
        if (data.ready) return void listen();
        if ("partial" in data) setPartial(normalizeSpeech(data.partial));
        if ("final" in data) {
          if (!data.final) return dispose(noSpeech);
          // Reuse the loaded model for a follow-up, never a previous stream.
          warm.current = worker!;
          warm.current.onmessage = warm.current.onerror = null;
          worker = undefined;
          expiry.current = window.setTimeout(() => {
            warm.current?.terminate();
            warm.current = null;
          }, 60000);
          dispose();
          latest.current(normalizeSpeech(data.final));
        }
      };
      worker.postMessage({terms: cameraNames});
    } catch { fail(); }
  }
  return { phase, partial, error, start, finish: () => current.current?.finish(),
    cancel: () => current.current?.cancel(), dismiss: () => setError("") };
}
