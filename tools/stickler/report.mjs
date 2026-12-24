import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { build } from "esbuild";

function run(args, input) {
  execFileSync(process.env.STICKLER_PYTHON || "python3", ["tools/stickler/score.py", ...args],
    { input, stdio: ["pipe", "inherit", "inherit"] });
}

export function checkStickler() {
  run(["--check"]);
}

export function report(directory, data) {
  const { mode, hash, manifest } = JSON.parse(readFileSync(join(directory, "manifest.json"), "utf8"));
  const { stage, version, config, threshold } = manifest;
  data.validateV3();
  const rows = data.examples.filter(row => row.split === stage);
  if (!["calibration", "holdout"].includes(stage) || !["live", "offline"].includes(mode) ||
      version !== data.version || hash !== createHash("sha256").update(JSON.stringify(manifest)).digest("hex") ||
      JSON.stringify(config.ids) !== JSON.stringify(rows.map(r => r.id))) throw Error("Invalid v3 manifest");
  // Gold labels stay on the scoring side, outside the request and artifact logs.
  const gold = rows.map(({ id, intent, expected, category }) => ({ id, intent, expected, category }));
  run([directory], JSON.stringify({ mode, hash, stage, version, threshold, gold }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [source, stage, file, cut] = process.argv.slice(2);
  const intent = source === "--intent";
  if (intent ? (process.argv.length !== 6 || !["calibration", "holdout"].includes(stage) ||
      !cut || !(Number(cut) >= 0 && Number(cut) <= 1)) : process.argv.length !== 3)
    throw Error("npm run conversation:stickler -- <run-directory> OR --intent <split> <predictions.jsonl> <threshold>");
  const bundle = await build({ entryPoints: ["tools/conversation-eval/v3.ts"], bundle: true,
    write: false, platform: "node", format: "esm" });
  const data = await import("data:text/javascript;base64," +
    Buffer.from(bundle.outputFiles[0].contents).toString("base64"));
  if (intent) {
    data.validateV3();
    const gold = data.examples.filter(r => r.split === stage)
      .map(({ id, intent, category }) => ({ id, intent, category }));
    run([resolve(file)], JSON.stringify({ mode: "import", stage, threshold: Number(cut), version: data.version, gold }));
  } else report(resolve(source), data);
}
