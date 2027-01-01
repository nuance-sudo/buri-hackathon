// Stage only the selected ASR. Each pinned catalog fixes revision, size and SHA-256.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const mode = process.env.VOICE_MODE ?? "v1";
if (!["v1", "v2", "v2-words", "v2-clean"].includes(mode)) throw Error("Invalid VOICE_MODE");
const v2 = mode !== "v1";
const pkg = v2 ? "chibi-runtime" : "chibi-runtime-v1";
const { fetchModel, resolve: lookup } = await import(pkg);
const name = v2 ? "chibi-asr-v2" : "chibi-asr";
const { entry, file } = lookup(name);
const dest = resolve("public/assets", name);
const target = join(dest, "model.gguf");
const fixture = process.env.VOICE_FIXTURE === "1" && process.env.VITE_PUBLIC_SITE !== "true";
const local = (v2 ? process.env.CHIBI_ASR_V2_MODEL : process.env.CHIBI_ASR_MODEL) || (existsSync(target) && target);
if (process.argv.includes("--public") && process.env.VITE_PUBLIC_SITE !== "true"
    && !fixture && !local && !v2) process.exit(0);

if (!fixture) {
  const bytes = await fetchModel(name, local ? { url: pathToFileURL(local) } : {});
  await mkdir(dest, { recursive: true });
  if (local !== target) await writeFile(target, bytes);
}
const files = ["LICENSE", `js/${entry.crate}.mjs`, "js/catalog.mjs", "js/fetch.mjs", "js/load.mjs"];
const stem = name.replaceAll("-", "_");
for (const build of ["relaxed", "simd"]) {
  for (const suffix of [".js", "_bg.wasm"]) files.push(`dist/${entry.crate}/web/${build}/${stem}${suffix}`);
}
for (const path of files) {
  await mkdir(dirname(join(dest, path)), { recursive: true });
  await copyFile(join("node_modules", pkg, path), join(dest, path));
}
await writeFile(join(dest, "NOTICE.txt"), [
  "Copyright 2026 Sakasegawa — Apache License 2.0 (see LICENSE)",
  "https://github.com/simulacra-inc/chibi-runtime",
  `https://github.com/${entry.repository}`,
  `https://huggingface.co/${entry.repository}/blob/${entry.revision}/${file.file}`,
  `INT8 SHA-256 ${file.sha256}`, "",
].join("\n"));
