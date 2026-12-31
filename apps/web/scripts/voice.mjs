// Only stage ASR. The pinned npm catalog supplies the revision, size and SHA-256.
import { copyFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { fetchModel } from "chibi-runtime";

const dest = resolve("public/assets/chibi-asr");
const target = join(dest, "model.gguf");
const fixture = process.env.VOICE_FIXTURE === "1" && process.env.VITE_PUBLIC_SITE !== "true";
if (process.argv.includes("--public") && process.env.VITE_PUBLIC_SITE !== "true"
    && !fixture && !existsSync(target)) process.exit(0);

const files = ["LICENSE", "js/asr.mjs", "js/catalog.mjs", "js/fetch.mjs", "js/load.mjs"];
for (const build of ["relaxed", "simd"]) {
  for (const name of ["chibi_asr.js", "chibi_asr_bg.wasm"]) files.push(`dist/asr/web/${build}/${name}`);
}
for (const file of files) {
  await mkdir(dirname(join(dest, file)), { recursive: true });
  await copyFile(join("node_modules/chibi-runtime", file), join(dest, file));
}
if (!fixture) {
  const local = process.env.CHIBI_ASR_MODEL || (existsSync(target) && target);
  const bytes = await fetchModel("chibi-asr", local ? { url: pathToFileURL(local) } : {});
  if (local !== target) await writeFile(target, bytes);
}
