import { load } from "./chibi-asr/js/asr.mjs";

let model, listener;
let confirmed = "", last = "";

function append(json) {
  const { utterances, partial } = JSON.parse(json);
  // One utterance can contain several finalized segments.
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
    } else if (data.turn) {
      // Close the utterance and keep listening with fresh recognizer state.
      append(listener.finish());
      listener.free();
      const text = confirmed.trim();
      listener = model.listen();
      confirmed = last = "";
      postMessage({turn: text});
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
