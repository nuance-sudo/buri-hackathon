let model, stream, options, v2;
let confirmed = "", last = "";

function openStream() {
  confirmed = last = "";
  stream = v2 ? model.stream(options) : model.listen();
}

function append(json) {
  const { utterances, partial } = JSON.parse(json);
  for (const { text } of utterances) confirmed += text;
  return (confirmed + (partial ?? "")).trim();
}

function transcript(text) {
  // A clipped えー can survive the model filter as a separate leading え、.
  const trimmed = text.trim();
  return options.fillers ? trimmed : trimmed.replace(/^えー*、\s*/, "");
}

function accept(samples) {
  // Each v2 update replaces the entire hypothesis. Short chunks may yield no update.
  if (v2) {
    const update = stream.accept(samples).at(-1);
    return update === undefined ? last : transcript(update);
  }
  const pcm = Int16Array.from(samples, x => Math.max(-32768, Math.min(32767, Math.round(x * 32768))));
  return append(stream.push(pcm));
}

self.onmessage = async ({ data }) => {
  try {
    if (data.start) {
      v2 = data.mode?.startsWith("v2") ?? false;
      const name = v2 ? "chibi-asr-v2" : "chibi-asr";
      const { load } = v2 ? await import("./chibi-asr-v2/js/asr-v2.mjs") : await import("./chibi-asr/js/asr.mjs");
      model ??= await load(name, { url: new URL(`./${name}/model.gguf`, self.location.href) });
      // Display separators are not spoken and may be outside the model vocabulary.
      const words = v2 && data.mode !== "v2" ? data.words.map(word => word.replace(/[・. ]/g, "")) : [];
      options = { words, fillers: data.mode !== "v2-clean" };
      openStream();
      postMessage({ready: true});
    } else if (data.turn || data.finish) {
      const result = stream.finish();
      if (!v2) append(result);
      const text = v2 ? transcript(result) : confirmed.trim();
      stream.free();
      stream = undefined;
      if (data.turn) openStream();
      postMessage(data.turn ? {turn: text} : {final: text});
    } else {
      const partial = accept(data);
      if (partial !== last) postMessage({partial: last = partial});
    }
  } catch {
    postMessage({error: true});
  }
};
