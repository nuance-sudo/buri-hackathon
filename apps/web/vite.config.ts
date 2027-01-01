import { existsSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { defineConfig } from "vite";
import { cityAsset } from "./city-model.mjs";

const mode = process.env.VOICE_MODE ?? "v1";
const v2 = mode !== "v1";
const asset = cityAsset();

const headers = {
  "Cross-Origin-Opener-Policy": "same-origin",
  "Cross-Origin-Embedder-Policy": "require-corp",
};
export default defineConfig({
  base: "./",
  server: { headers },
  preview: { headers },
  define: {
    "import.meta.env.VITE_VOICE_MODE": JSON.stringify(mode),
    "import.meta.env.VITE_VOICE_READY": existsSync(`public/assets/${v2 ? "chibi-asr-v2" : "chibi-asr"}/model.gguf`)
      || (process.env.VOICE_FIXTURE === "1" && process.env.VITE_PUBLIC_SITE !== "true"),
    __CITY_ASSET__: JSON.stringify("./" + asset.fileName),
  },
  plugins: [{
    name: "voice-distribution",
    writeBundle({ dir }) {
      // Never ship the comparison model alongside the selected one.
      if (dir && resolve(dir) === resolve("dist")) {
        rmSync(`${dir}/assets/${v2 ? "chibi-asr" : "chibi-asr-v2"}`, { recursive: true, force: true });
      }
    },
  }, {
    name: "toyama-city",
    configureServer(server) {
      server.middlewares.use("/" + asset.fileName, (_req, res) => {
        res.setHeader("Content-Type", "application/json");
        res.end(asset.source);
      });
    },
    generateBundle() {
      this.emitFile({ type: "asset", ...asset });
    },
  }],
});
