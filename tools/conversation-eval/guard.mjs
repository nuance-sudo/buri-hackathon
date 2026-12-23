import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

export function claimHoldout(common, hash) {
  const folder = join(common, "conversation-eval");
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, "kanburi-ja-3-holdout.started"), hash, { flag: "wx" });
}

export function ledger(prices, limit, caps) {
  let used = 0, exhausted = false;
  const calls = { resolve: 0, decide: 0, review: 0, actor: 0, analyze: 0 };
  const micros = n => Math.ceil(n * 1e6);
  if (![limit, ...Object.keys(caps).filter(k => caps[k]).map(k => prices[k])].every(n => n > 0 && Number.isSafeInteger(micros(n))))
    throw Error("Specify positive call ceilings and budget");
  return {
    reserve(kind) {
      const next = used + micros(prices[kind]);
      if (exhausted || !(calls[kind] < caps[kind]) || !(next <= Math.floor(limit * 1e6))) {
        exhausted = true;
        throw Error("Trial budget exhausted");
      }
      calls[kind]++;
      used = next;
    },
    usage: () => ({ calls: { ...calls }, reservedJPY: used / 1e6, exhausted }),
  };
}
