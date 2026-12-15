import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

export function readJson<T>(path: string): T {
  return JSON.parse(readFileSync(path, "utf8")) as T;
}

export function writeJson(path: string, content: unknown): void {
  writeFileSync(path, JSON.stringify(content, null, 2) + "\n", "utf8");
}

export function sha256(path: string): string {
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}
