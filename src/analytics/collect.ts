import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { isIsoDate } from "../contracts/dates.js";
import { fetchPassages } from "../passages/fetch.js";
import { digest, history } from "../passages/receipts.js";
import type { Target } from "../passages/receipts.js";

export interface BronzeStore {
  list(prefix: string): Promise<string[]>;
  getObject(key: string): Promise<Uint8Array>;
  putImmutable(key: string, bytes: Uint8Array): Promise<void>;
}

const ORIGINAL_FILE = /^[0-9a-f]{64}\.csv$/;
const RECEIPT_FILE = /^[0-9A-Za-z.+-]+\.json$/;

function put(root: string, key: string, bytes: Uint8Array): void {
  const path = join(root, key);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, bytes);
}

function files(dir: string, pattern: RegExp): string[] {
  return existsSync(dir) ? readdirSync(dir).filter((name) => pattern.test(name)).sort() : [];
}

export async function collectDay(store: BronzeStore, targets: Target[],
  options: Parameters<typeof fetchPassages>[2] & { retryMissingOnly?: boolean } = {}) {
  if (!targets.length) throw new Error("Specify at least one target");
  const date = targets[0].date;
  if (!isIsoDate(date) || targets.some((target) => target.date !== date)) {
    throw new Error("Targets must belong to one valid JST date");
  }
  const ids = new Set(targets.map(({ camera }) => camera.location_id));
  if (ids.size !== targets.length || [...ids].some((id) => !/^(?:0[1-9]|1[0-9]|2[0-7])$/.test(id))) {
    throw new Error("Targets must have unique supported camera IDs");
  }

  const root = mkdtempSync(join(tmpdir(), "collect-day-"));
  try {
    // Restore only this day's receipts; the key shape is checked before it becomes a local path.
    const restoredReceipts = new Set<string>();
    const prefix = `bronze/receipts/${date}/`;
    for (const key of await store.list(prefix)) {
      const [id, file, ...extra] = key.startsWith(prefix) ? key.slice(prefix.length).split("/") : [];
      if (!id || !file || extra.length || !ids.has(id) || !RECEIPT_FILE.test(file)) {
        throw new Error(`Unexpected receipt key: ${key}`);
      }
      put(root, key, await store.getObject(key));
      restoredReceipts.add(key);
    }

    // history() validates receipts; each referenced original must match its SHA-256.
    const restoredOriginals = new Set<string>();
    const pending: Target[] = [];
    for (const target of targets) {
      const receipts = history(root, target);
      if (options.retryMissingOnly && receipts.at(-1)?.status !== "not_found") continue;
      pending.push(target);
      for (const { content_sha256: sha } of receipts) {
        if (sha === null || restoredOriginals.has(sha)) continue;
        const key = `bronze/originals/${sha}.csv`;
        const bytes = await store.getObject(key);
        if (digest(bytes) !== sha) throw new Error(`Damaged stored original: ${key}`);
        put(root, key, bytes);
        restoredOriginals.add(sha);
      }
    }

    let result: Awaited<ReturnType<typeof fetchPassages>> | undefined;
    let originalsSaved = 0;
    let receiptsSaved = 0;
    try {
      result = await fetchPassages(root, pending, {
        ...options, refresh: options.retryMissingOnly || options.refresh,
      });
    } finally {
      // Originals first, so a stored receipt never points at a missing CSV, even after a stop or failure.
      const originals = join(root, "bronze", "originals");
      for (const name of files(originals, ORIGINAL_FILE)) {
        if (restoredOriginals.has(name.slice(0, -4))) continue;
        await store.putImmutable(`bronze/originals/${name}`, readFileSync(join(originals, name)));
        originalsSaved++;
      }
      for (const id of ids) {
        const dir = join(root, "bronze", "receipts", date, id);
        for (const name of files(dir, RECEIPT_FILE)) {
          const key = `${prefix}${id}/${name}`;
          if (restoredReceipts.has(key)) continue;
          await store.putImmutable(key, readFileSync(join(dir, name)));
          receiptsSaved++;
        }
      }
    }
    return { ...result, originalsSaved, receiptsSaved };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}
