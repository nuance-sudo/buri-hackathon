import { execFileSync } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { build } from "esbuild";

// Install the locked Linux arm64 binding separately from the x64 refresh Lambda.
await mkdir("dist", { recursive: true });
const staging = await mkdtemp("dist/map-build-");
const output = "dist/map-web/code";
try {
  for (const file of ["package.json", "package-lock.json"]) await cp(file, join(staging, file));
  execFileSync("npm", ["ci", "--cpu=arm64", "--os=linux", "--ignore-scripts", "--no-audit", "--no-fund"],
    { cwd: staging, stdio: "inherit" });
  const duck = join(staging, "node_modules/@duckdb");
  for (const file of ["duckdb.node", "libduckdb.so"]) await stat(join(duck, "node-bindings-linux-arm64", file));
  await rm(output, { recursive: true, force: true });
  await cp(duck, join(output, "node_modules/@duckdb"), { recursive: true });
  await writeFile(join(output, "package.json"), '{"type":"commonjs"}\n');
  await build({ entryPoints: ["src/api/map-entry.ts"], outfile: join(output, "index.js"),
    bundle: true, platform: "node", target: "node24", format: "cjs", external: ["@duckdb/node-api"] });
} finally {
  await rm(staging, { recursive: true, force: true });
}
