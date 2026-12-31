import { cp, mkdir, mkdtemp, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { zipSync } from "fflate";

const root = fileURLToPath(new URL("../../", import.meta.url));

async function bundleLambda(toyama: boolean, refresh = false) {
  const result = await build({
    absWorkingDir: root,
    entryPoints: [refresh ? "src/api/refresh.ts" : toyama ? "src/api/toyama-lambda.ts" : "src/api/lambda.ts"],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    external: toyama ? ["@aws-sdk/client-s3", "@duckdb/node-api"] : ["@aws-sdk/client-s3"],
    legalComments: "none",
    metafile: true,
    write: false,
  });
  const inputs = Object.keys(result.metafile.inputs);
  return { inputs, bundle: result.outputFiles[0].contents };
}

export async function buildLambda(outputDir: string) {
  const { inputs, bundle } = await bundleLambda(false);
  if (inputs.some((input) => /(?:@duckdb\/|iconv-lite|\.node$)/.test(input))) {
    throw new Error("Lambda bundle contains a local Parquet dependency");
  }
  const directory = resolve(outputDir);
  const codeDir = join(directory, "code");
  await mkdir(codeDir, { recursive: true });
  await writeFile(join(codeDir, "index.js"), bundle);
  const zipPath = join(directory, "analytics-api.zip");
  const zip = zipSync({ "index.js": bundle }, { level: 0, mtime: new Date(2000, 0, 1) });
  await writeFile(zipPath, zip);
  return { inputs, zipPath, codeDir };
}

// Web Functions run an HTTP server from index.js. Include the SDK in this standalone ZIP.
export async function buildWebFunction(outputDir: string) {
  const result = await build({
    absWorkingDir: root, entryPoints: ["src/api/web-entry.ts"], bundle: true, platform: "node",
    target: "node24", format: "cjs", legalComments: "none", write: false,
  });
  const directory = resolve(outputDir);
  await mkdir(directory, { recursive: true });
  const zipPath = join(directory, "analytics-web.zip");
  const zip = zipSync({ "index.js": result.outputFiles[0].contents }, { level: 6, mtime: new Date(2000, 0, 1) });
  await writeFile(zipPath, zip);
  return zipPath;
}

const duckdbPackages = [
  "@duckdb/node-api",
  "@duckdb/node-bindings",
  "@duckdb/node-bindings-linux-x64",
] as const;

async function duckdbPackage(name: typeof duckdbPackages[number]) {
  const directory = join(root, "node_modules", name);
  const metadata = JSON.parse(await readFile(join(directory, "package.json"), "utf8")) as {
    name: string;
    version: string;
    dependencies?: Record<string, string>;
    optionalDependencies?: Record<string, string>;
    os?: string[];
    cpu?: string[];
  };
  if (metadata.name !== name) throw new Error(`Expected installed package ${name}`);
  return { directory, ...metadata };
}

async function buildToyamaLambda() {
  if (process.platform !== "linux" || process.arch !== "x64") {
    throw new Error("Build the Toyama Lambda asset on Linux x64");
  }
  const [api, bindings, native] = await Promise.all(duckdbPackages.map(duckdbPackage));
  if (
    Object.keys(api.dependencies ?? {}).length !== 1 ||
    api.dependencies?.[bindings.name] !== bindings.version ||
    bindings.optionalDependencies?.[native.name] !== native.version ||
    Object.keys(bindings.dependencies ?? {}).length !== 0 ||
    Object.keys(native.dependencies ?? {}).length !== 0 ||
    !native.os?.includes("linux") || !native.cpu?.includes("x64")
  ) throw new Error("Installed DuckDB packages do not support the expected Linux x64 layout");

  for (const file of ["duckdb.node", "libduckdb.so"]) {
    if (!(await stat(join(native.directory, file))).isFile()) throw new Error(`Missing DuckDB native file ${file}`);
  }

  const { inputs, bundle } = await bundleLambda(true);
  if (inputs.some((input) => /(?:@duckdb\/|\.node$)/.test(input))) {
    throw new Error("Bundle DuckDB as separate Lambda dependencies");
  }
  const directory = join(root, "dist", "lambda-toyama");
  const codeDir = join(directory, "code");
  await mkdir(directory, { recursive: true });
  const staging = await mkdtemp(join(directory, "build-"));
  try {
    await mkdir(join(staging, "node_modules", "@duckdb"), { recursive: true });
    for (const { directory, name } of [api, bindings, native]) {
      await cp(directory, join(staging, "node_modules", name), { recursive: true, dereference: true });
    }
    await writeFile(join(staging, "index.js"), bundle);
    await cp(join(root, "data/weather/toyama-2026.zip"), join(staging, "toyama-2026.zip"));
    await writeFile(join(staging, "refresh.js"), (await bundleLambda(true, true)).bundle);
    await writeFile(join(staging, "package.json"), '{"type":"commonjs"}\n');
    await rm(codeDir, { recursive: true, force: true });
    await rename(staging, codeDir);
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
  return codeDir;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { output: { type: "string" }, toyama: { type: "boolean" }, web: { type: "boolean" } } });
  if (values.web && values.toyama) throw new Error("Choose one Lambda target");
  if (values.web) {
    console.log("Built Web Function ZIP:", await buildWebFunction(values.output ?? "dist/web-function"));
  } else if (values.toyama) {
    if (values.output !== undefined) throw new Error("--toyama builds dist/lambda-toyama/code");
    console.log(`Built Toyama Lambda asset: ${await buildToyamaLambda()}`);
  } else {
    const result = await buildLambda(values.output ?? "dist/lambda");
    console.log(`Built Lambda ZIP: ${result.zipPath}`);
  }
}
