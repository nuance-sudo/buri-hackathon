import { mkdir, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { build } from "esbuild";
import { zipSync } from "fflate";

export async function buildLambda(outputDir: string) {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const result = await build({
    absWorkingDir: root,
    entryPoints: ["src/api/lambda.ts"],
    bundle: true,
    platform: "node",
    target: "node24",
    format: "cjs",
    external: ["@aws-sdk/client-s3", "@aws-sdk/client-secrets-manager"],
    legalComments: "none",
    metafile: true,
    write: false,
  });
  const inputs = Object.keys(result.metafile.inputs);
  if (inputs.some((input) => /(?:@duckdb\/|iconv-lite|\.node$)/.test(input))) {
    throw new Error("Lambda bundle contains a local Parquet dependency");
  }
  const bundle = result.outputFiles[0].contents;
  const directory = resolve(outputDir);
  const codeDir = join(directory, "code");
  await mkdir(codeDir, { recursive: true });
  await writeFile(join(codeDir, "index.js"), bundle);
  const zipPath = join(directory, "analytics-api.zip");
  const zip = zipSync({ "index.js": bundle }, { level: 0, mtime: new Date(2000, 0, 1) });
  await writeFile(zipPath, zip);
  return { inputs, zipPath, codeDir };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { values } = parseArgs({ options: { output: { type: "string", default: "dist/lambda" } } });
  const result = await buildLambda(values.output!);
  console.log(`Built Lambda ZIP: ${result.zipPath}`);
}
