import { existsSync } from "node:fs";
import { defineConfig } from "vite";
import { cityAsset } from "./city-model.mjs";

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
    "import.meta.env.VITE_VOICE_READY": existsSync("public/assets/chibi-asr/model.gguf")
      || (process.env.VOICE_FIXTURE === "1" && process.env.VITE_PUBLIC_SITE !== "true"),
    __CITY_ASSET__: JSON.stringify("./" + asset.fileName),
  },
  plugins: [{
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
