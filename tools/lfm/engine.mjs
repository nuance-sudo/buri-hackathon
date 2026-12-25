import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { completion, task } from "./choices.mjs";

export const weights = {
  Q4_K_M: "7e6f72643caafc9a68256686638c4d7916f2cec76d1df478d4c3ddcd95a6aed4",
  Q8_0: "be036a757295e550098b85e13f6af2735d0fa73b41e1156a40c7d8e8e32a5766",
};

const rss = pid => {
  try { return Number(readFileSync("/proc/" + pid + "/status", "utf8").match(/^VmRSS:\s+(\d+)/m)[1]); }
  catch { return null; }
};

// One model per environment. Only this adapter can reach llama-server.
export function engine(bin, model, quant, port = 17233) {
  if (!Object.hasOwn(weights, quant)) throw new Error("Unknown quantization");
  const url = "http://127.0.0.1:" + port;
  let child, busy = false;
  async function start() {
    const begin = performance.now();
    const proc = spawn(bin, ["--offline", "-t", "2", "-tb", "2", "-c", "1024", "-np", "1",
      "--no-ui", "--no-slots", "--host", "127.0.0.1", "--port", String(port), "-m", model],
      { env: { PATH: "/usr/bin:/bin", HOME: "/tmp", LLAMA_LOG_LEVEL: "1" }, stdio: "ignore" });
    child = proc;
    const clear = () => { if (child === proc) child = undefined; };
    proc.once("error", clear).once("exit", clear);
    while (performance.now() - begin < 60000 && child) {
      await delay(50);
      const res = await fetch(url + "/health", { signal: AbortSignal.timeout(500) }).catch(() => null);
      if (res && (await res.json().catch(() => null))?.status === "ok" && child) return Math.round(performance.now() - begin);
    }
    if (child) proc.kill();
    throw new Error("Model failed to start");
  }
  return {
    close() { child?.kill(); },
    async choose(request) {
      if (busy) throw new Error("Busy");
      const job = task(request);
      busy = true;
      try {
        const loadMs = child ? 0 : await start();
        const begin = performance.now();
        const res = await fetch(url + "/v1/chat/completions", {
          method: "POST", headers: { "content-type": "application/json" },
          body: JSON.stringify(completion(job)), signal: AbortSignal.timeout(25000),
        });
        if (!res.ok) throw new Error("Inference failed: " + res.status);
        const output = await res.json();
        const letter = output.choices?.[0]?.message?.content;
        const i = job.question.choices.findIndex(c => c.value === letter);
        if (i < 0 || output.usage?.completion_tokens !== 1) throw new Error("Invalid choice");
        return { hash: job.hash, letter, choice: job.choices[i].id, quant, loadMs,
          inferenceMs: Math.round(performance.now() - begin), tokens: output.usage.prompt_tokens,
          cached: output.usage.prompt_tokens_details?.cached_tokens, build: output.system_fingerprint,
          modelRssKiB: rss(child?.pid), nodeRssKiB: Math.round(process.memoryUsage.rss() / 1024) };
      } finally {
        busy = false;
      }
    },
  };
}
