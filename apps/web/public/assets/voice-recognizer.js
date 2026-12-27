import { Transcriber, ModelArch } from "./moonshine-0.1.6-ja/index.js";

const files = ["frontend.model.ort", "frontend.weights.ort", "encoder.ort", "adapter.ort",
  "decoder_kv.ort", "cross_kv.ort", "streaming_config.json", "tokenizer.bin"];
let model, stream, terms, last = "";
function read() {
  return stream.transcribe().lines.map(line => line.text).join("").trim();
}
self.onmessage = async ({ data }) => {
  try {
    if (data.terms) {
      terms = data.terms;
      if (!model) {
        const pairs = await Promise.all(files.map(async name => {
          const response = await fetch("./moonshine-0.1.6-ja/" + name, {cache: "force-cache"});
          if (!response.ok) throw new Error(name);
          return [name, new Uint8Array(await response.arrayBuffer())];
        }));
        model = await Transcriber.load({ files: Object.fromEntries(pairs),
          modelArch: ModelArch.TinyStreaming, options: { keyterm_boost: "2.0" } });
      }
      last = "";
      stream = model.createStream();
      stream.start();
      postMessage({ready: true});
    } else if (data.finish) {
      // Bias only the final pass. Never send the final candidate list during dictation.
      model.setKeyterms(terms);
      stream.stop();
      const text = read();
      stream.close();
      model.setKeyterms([]);
      postMessage({final: text});
    } else {
      stream.addAudio(data, 16000);
      const partial = read();
      if (partial !== last) postMessage({partial: last = partial});
    }
  } catch {
    postMessage({error: true});
  }
};
