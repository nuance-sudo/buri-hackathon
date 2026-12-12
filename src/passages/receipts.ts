import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { isIsoDate } from "../contracts/dates.js";
import { DataClassification } from "../contracts/enums.js";
import { csvRows, parsePedestrian } from "../adapters/normalization.js";
import { readJson, sha256 } from "../adapters/storage.js";

export const SOURCE_PAGE = "https://www.city.toyama.lg.jp/business/shokogyo/1010599/1012303.html";
export const ATTRIBUTION = "富山市 AI カメラ人流データ";
const BASE_URL = "https://toyama-ai.com/toyama_aicamera/csv";
const FIRST_DAY = "2023-02-25";
const ONE_DAY = 86_400_000;
const JST_OFFSET = 9 * 3600_000;

export interface Camera {
  location_id: string;
  supports_attributes: boolean;
}
export interface Target {
  camera: Camera;
  date: string;
}
export interface Range {
  from: string;
  to: string;
}
const RECEIPT_STATUSES = [
  "available", "not_found", "missing_metric", "http_error", "transport_error", "invalid_csv",
] as const;
export type ReceiptStatus = typeof RECEIPT_STATUSES[number];

export function isCompletedAcquisition(status: ReceiptStatus | undefined): boolean {
  return status === "available" || status === "not_found" || status === "missing_metric";
}
export interface Receipt {
  location_id: string;
  observed_date_jst: string;
  fetched_at_jst: string;
  source_url: string;
  http_status: number | null;
  status: ReceiptStatus;
  content_sha256: string | null;
  error?: string;
  original_dataset_version?: string;
}

export function digest(content: string | Uint8Array): string {
  return createHash("sha256").update(content).digest("hex");
}

export function timestampJst(value: string): string {
  const parts = /^(\d{4}-\d{2}-\d{2})T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.(\d{1,6}))?(?:Z|\+09:00)$/.exec(value);
  if (!parts || !isIsoDate(parts[1])) throw new Error(`Expected an ISO timestamp with Z or +09:00: ${value}`);
  const local = new Date(Date.parse(value) + JST_OFFSET).toISOString();
  const fraction = (parts[2] ?? "").padEnd(6, "0");
  return `${local.slice(0, 19)}.${fraction}+09:00`;
}

export function rangeTargets({ from, to }: Range, cameras: readonly Camera[]): Target[] {
  if (!isIsoDate(from) || !isIsoDate(to) || from < FIRST_DAY || to < from) {
    throw new Error(`Specify a valid JST date range beginning on or after ${FIRST_DAY}`);
  }
  const sorted = [...cameras].sort((a, b) => a.location_id.localeCompare(b.location_id));
  if (!sorted.length || new Set(sorted.map((camera) => camera.location_id)).size !== sorted.length ||
      sorted.some(({ location_id, supports_attributes }) =>
        !/^(?:0[1-9]|1[0-9]|2[0-7])$/.test(location_id) || typeof supports_attributes !== "boolean")) {
    throw new Error("Expected unique, supported camera IDs in the catalog");
  }
  const result: Target[] = [];
  for (let day = Date.parse(from); day <= Date.parse(to); day += ONE_DAY) {
    const date = new Date(day).toISOString().slice(0, 10);
    for (const camera of sorted) result.push({ date, camera });
  }
  return result;
}

export function sourceUrl({ camera: { location_id: id }, date }: Target): string {
  const [year, month] = date.split("-");
  return `${BASE_URL}/${id}/${year}/${month}/${id}_${date.replaceAll("-", "")}.csv`;
}

export function expectedAt(date: string): string {
  const nextDay = new Date(Date.parse(date) + ONE_DAY).toISOString().slice(0, 10);
  return timestampJst(`${nextDay}T01:00:00+09:00`);
}

function atomicWrite(path: string, bytes: string | Uint8Array): void {
  mkdirSync(dirname(path), { recursive: true });
  const temp = join(dirname(path), `.${randomUUID()}.part`);
  try {
    writeFileSync(temp, bytes, { flag: "wx" });
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function originalsPath(root: string, sha256: string): string {
  if (!/^[0-9a-f]{64}$/.test(sha256)) throw new Error("Invalid original SHA-256");
  return join(root, "bronze", "originals", `${sha256}.csv`);
}

function receiptDirectory(root: string, { camera: { location_id }, date }: Target): string {
  return join(root, "bronze", "receipts", date, location_id);
}

function receiptFile(receipt: Receipt, json: string): string {
  return `${receipt.fetched_at_jst.replaceAll(":", "-")}-${digest(json)}.json`;
}

export function history(root: string, target: Target): Receipt[] {
  const dir = receiptDirectory(root, target);
  if (!existsSync(dir)) return [];
  return readdirSync(dir).filter((file) => file.endsWith(".json")).sort().map((file) => {
    const path = join(dir, file);
    const json = readFileSync(path, "utf8");
    const receipt = JSON.parse(json) as Receipt;
    if (receiptFile(receipt, json) !== file || receipt.fetched_at_jst !== timestampJst(receipt.fetched_at_jst) ||
        receipt.location_id !== target.camera.location_id || receipt.observed_date_jst !== target.date ||
        receipt.source_url !== sourceUrl(target) || !RECEIPT_STATUSES.includes(receipt.status) ||
        (receipt.content_sha256 !== null && !/^[0-9a-f]{64}$/.test(receipt.content_sha256)) ||
        ((receipt.status === "available" || receipt.status === "missing_metric") &&
          (receipt.http_status !== 200 || receipt.content_sha256 === null)) ||
        (receipt.status === "not_found" && (receipt.http_status !== 404 || receipt.content_sha256 !== null))) {
      throw new Error(`Damaged or misplaced receipt: ${path}`);
    }
    return receipt;
  });
}

// Some archived exports contain only the ten all-zero attribute rows and a zero filler row.
function hasLegacyMissingMetric(path: string): boolean {
  let rows: string[][];
  try {
    rows = csvRows(path, "cp932");
  } catch (error) {
    if (!(error instanceof Error) || "code" in error) throw error;
    return false;
  }
  const [heading, hours, ...body] = rows;
  const attributeLabels = [
    ...Array.from({ length: 8 }, (_, age) => ["年代", String(age * 10)]),
    ["性別", "男性"], ["性別", "女性"],
  ];
  return heading?.length === 26 && heading[0] === "項目" && heading[1] === "データ名" &&
    heading.slice(2).every((cell) => cell === "") &&
    hours?.length === 26 && hours[0] === "時間" && hours[1] === "" &&
    hours.slice(2).every((cell, hour) => cell === `${hour}:00` || cell === `${String(hour).padStart(2, "0")}:00`) &&
    body.length === 11 &&
    attributeLabels.every(([group, label], index) => body[index][0] === group && body[index][1] === label) &&
    body.every((row) => row.length === 26 && row.slice(2).every((cell) => cell === "0")) &&
    body[10][0] === "0" && body[10][1] === "0";
}

export function saveReceipt(root: string, target: Target, result: Pick<Receipt,
  "http_status" | "status" | "error" | "original_dataset_version">, acquiredAt: string,
  bytes?: Uint8Array): Receipt {
  const receipt: Receipt = {
    location_id: target.camera.location_id,
    observed_date_jst: target.date,
    source_url: sourceUrl(target),
    fetched_at_jst: timestampJst(acquiredAt),
    ...result,
    content_sha256: bytes === undefined ? null : digest(bytes),
  };
  if (bytes !== undefined) {
    const path = originalsPath(root, receipt.content_sha256!);
    if (!existsSync(path)) atomicWrite(path, bytes);
    if (sha256(path) !== receipt.content_sha256) throw new Error(`Damaged original: ${path}`);
    try {
      normalize(root, target, receipt);
    } catch (error) {
      if (!(error instanceof Error) || "code" in error) throw error;
      if (hasLegacyMissingMetric(path)) {
        receipt.status = "missing_metric";
        receipt.error = "Legacy pedestrian CSV has no passing_count metric";
      } else {
        receipt.status = "invalid_csv";
        receipt.error = error.message.replaceAll(path, "<csv>");
      }
    }
  }
  const json = JSON.stringify(receipt, null, 2) + "\n";
  const path = join(receiptDirectory(root, target), receiptFile(receipt, json));
  if (!existsSync(path)) atomicWrite(path, json);
  else if (readFileSync(path, "utf8") !== json) throw new Error(`Damaged receipt: ${path}`);
  return receipt;
}

export function sourceIdentity(receipt: Receipt) {
  return {
    source_id: "passages",
    dataset_version: `passages-${digest(JSON.stringify(receipt))}`,
    fetched_at_jst: receipt.fetched_at_jst,
    data_classification: DataClassification.OBSERVED,
  };
}

export function normalize(root: string, target: Target, receipt: Receipt) {
  const path = receipt.content_sha256 === null ? null : originalsPath(root, receipt.content_sha256);
  if (path !== null && sha256(path) !== receipt.content_sha256) throw new Error(`Damaged original: ${path}`);
  return parsePedestrian(path, target.date, target.camera, sourceIdentity(receipt));
}

export function selectVersion(receipts: readonly Receipt[], asOf: string) {
  let selected: Receipt | undefined;
  let latest: Receipt | undefined;
  let firstAvailable: Receipt | undefined;
  let arrivalsAfter404 = 0;
  let corrections = 0;
  let sawOverdue404 = false;
  for (const receipt of receipts) {
    if (receipt.fetched_at_jst > asOf) break;
    latest = receipt;
    if (receipt.status === "not_found" && selected?.status !== "available") {
      selected ??= receipt;
      sawOverdue404 ||= receipt.fetched_at_jst >= expectedAt(receipt.observed_date_jst);
    }
    if (receipt.status !== "available") continue;
    firstAvailable ??= receipt;
    if (selected?.status === "available" && selected.content_sha256 !== receipt.content_sha256) corrections++;
    if (selected?.status !== "available" && sawOverdue404) arrivalsAfter404++;
    if (selected?.content_sha256 !== receipt.content_sha256) selected = receipt;
  }
  return { selected, latest, firstAvailable, arrivalsAfter404, corrections };
}

interface BronzeReceipt {
  source_id: string;
  dataset_version: string;
  object_path: string;
  http_status: number;
  fetched_at_jst: string;
  content_sha256: string | null;
  source_url: string;
  data_classification: string;
}

export function importBronze(root: string, bronze: string, targets: readonly Target[]) {
  const batch = readJson<{ receipts: BronzeReceipt[] }>(join(bronze, "bronze_batch.json"));
  const byObject = new Map<string, BronzeReceipt[]>();
  for (const entry of batch.receipts) {
    if (entry.source_id !== "passages") continue;
    const list = byObject.get(entry.object_path) ?? [];
    list.push(entry);
    byObject.set(entry.object_path, list);
  }
  const counts = { available: 0, not_found: 0, missing_metric: 0, invalid_csv: 0, absent_from_import: 0 };
  for (const target of targets) {
    const object = `pedestrian/${target.camera.location_id}_${target.date}.csv`;
    const entries = byObject.get(object) ?? [];
    if (!entries.length) counts.absent_from_import++;
    for (const entry of entries) {
      const { dataset_version: version, http_status: status, content_sha256: hash } = entry;
      if (!/^[\w-]+$/.test(version) || ![200, 404].includes(status) || entry.source_url !== sourceUrl(target) ||
          entry.data_classification !== DataClassification.OBSERVED) {
        throw new Error(`Unexpected Bronze source or receipt for ${object}`);
      }
      const onDisk = readJson<BronzeReceipt>(join(bronze, "receipts", "passages", version, object + ".json"));
      for (const key of Object.keys(entry) as (keyof BronzeReceipt)[]) {
        if (onDisk[key] !== entry[key]) throw new Error(`Bronze receipt differs from the batch for ${object}: ${key}`);
      }
      const bytes = status === 200 ? readFileSync(join(bronze, "originals", "passages", version, object)) : undefined;
      if ((bytes ? digest(bytes) : null) !== hash) throw new Error(`Bronze CSV and receipt SHA-256 differ for ${object}`);
      const saved = saveReceipt(root, target, {
        http_status: status, status: status === 200 ? "available" : "not_found", original_dataset_version: version,
      }, entry.fetched_at_jst, bytes);
      if (saved.status in counts) counts[saved.status as keyof typeof counts]++;
    }
  }
  return counts;
}
