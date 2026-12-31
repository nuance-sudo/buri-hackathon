import { load } from "./chibi-asr/js/asr.mjs";

let model, listener;
let confirmed = "", last = "";

function append(json) {
  const { utterances, partial } = JSON.parse(json);
  // One 20-second recording can contain several finalized utterances.
  for (const { text } of utterances) confirmed += text;
  return (confirmed + (partial ?? "")).trim();
}

self.onmessage = async ({ data }) => {
  try {
    if (data.start) {
      model ??= await load("chibi-asr", { url: new URL("./chibi-asr/model.gguf", self.location.href) });
      listener = model.listen();
      confirmed = last = "";
      postMessage({ready: true});
    } else if (data.finish) {
      append(listener.finish());
      listener.free();
      listener = undefined;
      postMessage({final: confirmed.trim()});
      confirmed = last = "";
    } else {
      const pcm = Int16Array.from(data, x => Math.max(-32768, Math.min(32767, Math.round(x * 32768))));
      const partial = append(listener.push(pcm));
      if (partial !== last) postMessage({partial: last = partial});
    }
  } catch {
    postMessage({error: true});
  }
};
