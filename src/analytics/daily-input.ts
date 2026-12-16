import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname, resolve, sep } from "node:path";
import { unzipSync } from "fflate";
import { isIsoDate } from "../contracts/dates.js";
import { isCompletedAcquisition } from "../passages/receipts.js";
import type { Range } from "../passages/receipts.js";
import type { loadRealInput } from "./real-input.js";

const ONE_DAY = 86_400_000;
const JST_OFFSET = 9 * 3_600_000;
const WINDOW_DAYS = 11;
// toyama-daily's Through is the final observation date. Its last runs can still fill late data.
const THROUGH = Date.parse("2027-01-09");
const MAX_TOTAL_BYTES = 128 * 1024 * 1024;
const CAMERA_IDS = Array.from({ length: 27 }, (_, index) => String(index + 1).padStart(2, "0"));

const isoDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** JST yesterday (capped at the collection limit) is `to`; `from` is 10 days earlier, so the range holds 11 inclusive days. */
export function dailyRange(now: Date): Range {
  assert(Number.isFinite(now.getTime()), "Invalid current time");
  const jstMidnight = Math.floor((now.getTime() + JST_OFFSET) / ONE_DAY) * ONE_DAY;
  const to = Math.min(jstMidnight - ONE_DAY, THROUGH);
  return { from: isoDay(to - (WINDOW_DAYS - 1) * ONE_DAY), to: isoDay(to) };
}

// Receipt names are `${fetched_at_jst with ":" replaced by "-"}-${sha256}.json`.
const RECEIPT_PATH = /^bronze\/receipts\/(\d{4}-\d{2}-\d{2})\/(0[1-9]|1\d|2[0-7])\/\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2}\.\d{6}\+09-00-[0-9a-f]{64}\.json$/;
const ORIGINAL_PATH = /^bronze\/originals\/[0-9a-f]{64}\.csv$/;

/** Safely extract only the receipt and original files of an existing ledger ZIP. */
export function extractLedger(bytes: Uint8Array, directory: string): void {
  assert(bytes.length > 0, "Empty ledger archive");
  const seen = new Set<string>();
  let total = 0;
  const files = unzipSync(bytes, { filter: ({ name, originalSize }) => {
    const segments = name.split("/");
    assert(!name.includes("\\") && !name.includes("\0") && !name.startsWith("/") && !/^[A-Za-z]:/.test(name) &&
      !segments.includes(".."), `Unsafe ledger archive path: ${name}`);
    const inPrefix = name.startsWith("bronze/receipts/") || name.startsWith("bronze/originals/");
    if (!inPrefix) return false;
    if (name.endsWith("/")) return false;
    const match = RECEIPT_PATH.exec(name);
    assert(ORIGINAL_PATH.test(name) || (match !== null && isIsoDate(match[1])), `Invalid ledger archive path: ${name}`);
    assert(!seen.has(name), `Duplicate ledger archive entry: ${name}`);
    seen.add(name);
    assert((total += originalSize) <= MAX_TOTAL_BYTES, "Ledger archive exceeds 128 MiB");
    return true;
  } });
  const entries = Object.entries(files);
  assert(entries.length > 0, "Ledger archive contains no receipts or originals");
  const root = resolve(directory);
  const targets = entries.map(([name, content]) => {
    const path = resolve(root, name);
    assert(path.startsWith(root + sep), `Ledger path escapes the directory: ${name}`);
    assert(!existsSync(path), `Refusing to overwrite: ${name}`);
    return { path, content };
  });
  for (const { path, content } of targets) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, content, { flag: "wx" });
  }
}

/** Require every camera/day of the report to be a completed acquisition (404 and missing_metric count as explicit absence). */
export function checkDailyCoverage(report: ReturnType<typeof loadRealInput>["report"],
  previous?: ReturnType<typeof loadRealInput>["report"]): void {
  const { from, to } = report.range;
  assert(isIsoDate(from) && isIsoDate(to), "Invalid report range");
  assert.equal(Date.parse(to) - Date.parse(from), (WINDOW_DAYS - 1) * ONE_DAY, "Unexpected daily range");
  const days: string[] = [];
  for (let day = Date.parse(from); day <= Date.parse(to); day += ONE_DAY) days.push(isoDay(day));
  assert.equal(report.selection.length, WINDOW_DAYS * CAMERA_IDS.length, "Unexpected daily selection size");
  assert.deepEqual([...report.cameraIds].sort(), CAMERA_IDS, "Expected cameras 01-27");
  const observed = new Set(report.selection.filter(row => row.selectedHash).map(row => `${row.date}/${row.locationId}`));
  for (const row of previous?.selection ?? []) {
    if (row.selectedHash && row.date >= from && row.date <= to) {
      assert(observed.has(`${row.date}/${row.locationId}`), `Lost observation: ${row.date} camera ${row.locationId}`);
    }
  }
  const latest = new Map(report.selection.map(entry => [`${entry.date}/${entry.locationId}`, entry.latestStatus]));
  const status = (date: string, id: string) => latest.get(`${date}/${id}`) ?? undefined;
  assert(CAMERA_IDS.some(id => status(to, id) === "available"), `No camera has data for the previous day: ${to}`);
  for (const date of days) for (const id of CAMERA_IDS) {
    assert(isCompletedAcquisition(status(date, id)),
      `Incomplete acquisition: ${date} camera ${id} (${status(date, id) ?? "not_acquired"})`);
  }
}
