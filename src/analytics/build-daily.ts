import { readFileSync, readdirSync, mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";
import { zipSync } from "fflate";
import { digest } from "../passages/receipts.js";

// Package the locked SDK clients and the Linux native DuckDB dependencies, never local input data.
if (process.platform !== "linux" || process.arch !== "x64") throw new Error("Build on Linux x64");
const root = fileURLToPath(new URL("../../", import.meta.url));
const bundle = await build({
  absWorkingDir: root, entryPoints: ["src/analytics/daily.ts"], bundle: true, platform: "node",
  target: "node24", format: "esm", external: ["@duckdb/node-api"], write: false,
  banner: { js: 'import { createRequire as makeDailyRequire } from "node:module"; const require = makeDailyRequire(import.meta.url);' },
});
const files: Record<string, Uint8Array> = { "index.mjs": bundle.outputFiles[0].contents };
for (const name of ["node-api", "node-bindings", "node-bindings-linux-x64"]) {
  const prefix = `node_modules/@duckdb/${name}/`;
  for (const entry of readdirSync(join(root, prefix), { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const path = join(entry.parentPath, entry.name);
    files[path.slice(root.length)] = readFileSync(path);
  }
}
for (const name of ["duckdb.node", "libduckdb.so"]) {
  if (!files[`node_modules/@duckdb/node-bindings-linux-x64/${name}`]) throw new Error(`Missing ${name}`);
}
const zip = zipSync(files, { level: 6, mtime: new Date(2000, 0, 1) });
const output = resolve(root, "dist/analytics-daily");
mkdirSync(output, { recursive: true });
writeFileSync(join(output, "function.zip"), zip);
console.log(digest(zip));
