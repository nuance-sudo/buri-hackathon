import { readFile, rename, writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { receipt } from "./receipt.js";
import { mapData } from "./processor.js";

export function toPublicFeed(inputs: unknown[]) {
  const files = inputs.map(input => receipt.parse(input));
  files.sort((a, b) => (b.fetched_at ?? "").localeCompare(a.fetched_at ?? ""));
  const { data } = mapData(files);
  if (!data.rows.length) throw Error("No events with map areas");
  const body = JSON.stringify(data);
  if (Buffer.byteLength(body) > 4_000_000) throw Error("Event map exceeds 4 MB");
  return body;
}

async function publish(paths: string[]) {
  if (!paths.length) throw Error("Specify local event receipt files");
  const inputs = await Promise.all(paths.map(async path => JSON.parse(await readFile(path, "utf8"))));
  const body = toPublicFeed(inputs);
  const output = "apps/web/dist/assets/map-events.json";
  const temporary = output + "." + process.pid + ".tmp";
  await writeFile(temporary, body, { flag: "wx" });
  await rename(temporary, output);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  publish(process.argv.slice(2)).catch(() => {
    console.error("イベントの書き出しに失敗しました。受付 JSON とビルド先を確認してください。");
    process.exitCode = 1;
  });
}
