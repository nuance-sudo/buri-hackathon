import { defineConfig } from "vite";
import { cityAsset } from "./city-model.mjs";

const asset = cityAsset();

export default defineConfig({
  base: "./",
  define: { __CITY_ASSET__: JSON.stringify("./" + asset.fileName) },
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
