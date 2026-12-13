import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tmpdir } from "node:os";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connect, readJson, select, sqlString, writeJson } from "../src/adapters/storage.js";
import { fetchPassages } from "../src/passages/fetch.js";
import { digest, history, importBronze, rangeTargets, saveReceipt, selectVersion, sourceUrl, timestampJst } from "../src/passages/receipts.js";
import { buildPassages } from "../src/passages/snapshot.js";

const CHART_DAY = "2026-12-06";
const range = { from: CHART_DAY, to: CHART_DAY };
const camera = { location_id: "01", supports_attributes: true };
const [target] = rangeTargets(range, [camera]);
const cap = (hms: string) => timestampJst(`2026-12-07T${hms}+09:00`);
const available = { status: "available", http_status: 200 } as const;
const notFound = { status: "not_found", http_status: 404 } as const;

function csv(counts: readonly (number | null)[], notice?: string): Buffer {
  const rows = [
    ["項目", "データ名", ...Array(24).fill("")],
    ["時間", "", ...Array.from({ length: 24 }, (_, index) => `${index}:00`)],
    ["人流", "通行人数", ...counts],
    ...(notice ? [[notice]] : []),
  ];
  return iconv.encode(rows.map((row) => row.join(",")).join("\r\n"), "cp932");
}

function legacyNoPassingCount(firstAgeCount = 0): Buffer {
  const zero = Array(24).fill(0);
  const rows = [
    ["項目", "データ名", ...Array(24).fill("")],
    ["時間", "", ...Array.from({ length: 24 }, (_, hour) => `${String(hour).padStart(2, "0")}:00`)],
    ...Array.from({ length: 8 }, (_, age) => ["年代", age * 10, age === 0 ? firstAgeCount : 0, ...zero.slice(1)]),
    ["性別", "男性", ...zero], ["性別", "女性", ...zero], Array(26).fill(0),
  ];
  return iconv.encode(rows.map((row) => row.join(",")).join("\r\n"), "cp932");
}

describe("daily pedestrian updates", () => {
  let root: string;
  beforeEach(() => { root = mkdtempSync(join(tmpdir(), "toyama-passages-")); });
  afterEach(() => { rmSync(root, { recursive: true, force: true }); });

  it("normalizes equivalent instants without dropping microsecond ordering", () => {
    expect(timestampJst("2026-12-06T16:00:00.123456Z")).toBe(cap("01:00:00.123456"));
    expect(timestampJst("2027-01-01T23:59:59Z")).toBe("2027-01-02T08:59:59.000000+09:00");
    expect(() => timestampJst("2026-02-29T00:00:00Z")).toThrow("Expected an ISO timestamp");
    expect(() => rangeTargets({ from: "2023-02-24", to: "2023-02-24" }, [camera])).toThrow("valid JST date range");
  });

  it("selects only evidence acquired by cutoff and preserves prior data after failed or unchanged refreshes", () => {
    const zero = csv(Array(24).fill(0));
    const corrected = csv(Array(24).fill(9));
    const missing = saveReceipt(root, target, notFound, cap("01:01:00"));
    const first = saveReceipt(root, target, available, cap("03:00:00.000002"), zero);
    saveReceipt(root, target, available, cap("03:30:00"), zero);
    saveReceipt(root, target, available, cap("03:30:00"), zero);
    const correctedVersion = saveReceipt(root, target, available, cap("04:00:00"), corrected);
    const invalid = saveReceipt(root, target, available, cap("05:00:00"), Buffer.from("<html>not CSV</html>"));
    expect(invalid.status).toBe("invalid_csv");
    const last = saveReceipt(root, target, notFound, cap("06:00:00"));
    const records = history(root, target);

    expect(records).toHaveLength(6);
    expect(selectVersion(records, cap("01:00:00")).selected).toBeUndefined();
    expect(selectVersion(records, cap("03:00:00.000001")).selected).toEqual(missing);
    expect(selectVersion(records, cap("03:00:00.000002")).selected).toEqual(first);
    expect(selectVersion(records, cap("03:45:00")).selected).toEqual(first);
    expect(selectVersion(records, cap("06:00:00"))).toEqual({
      selected: correctedVersion, latest: last, firstAvailable: first, arrivalsAfter404: 1, corrections: 1,
    });
  });

  it("rejects a modified receipt or a receipt moved to another camera", () => {
    saveReceipt(root, target, notFound, cap("01:01:00"));
    const path = join(root, "bronze/receipts", CHART_DAY, "01");
    const [file] = readdirSync(path);
    const contents = readFileSync(join(path, file), "utf8");
    writeFileSync(join(path, file), contents + " ");
    expect(() => history(root, target)).toThrow("Damaged or misplaced receipt");

    const [other] = rangeTargets(range, [{ ...camera, location_id: "02" }]);
    const otherPath = join(root, "bronze/receipts", CHART_DAY, "02");
    mkdirSync(otherPath);
    writeFileSync(join(otherPath, file), contents);
    expect(() => history(root, other)).toThrow("Damaged or misplaced receipt");
  });

  it("does not request CSVs before the next-day scheduled JST update", async () => {
    const request = vi.fn<typeof fetch>();
    await expect(fetchPassages(root, [target], { request, now: () => Date.parse(cap("00:59:59")) }))
      .rejects.toThrow("next-day 01:00 JST");
    expect(request).not.toHaveBeenCalled();
  });

  it("retrieves serially with backoff and skips entries after a successful or 404 result", async () => {
    let clock = Date.parse(cap("01:30:00"));
    const starts: number[] = [];
    const request = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => {
        starts.push(clock);
        return new Response(null, { status: 503, headers: { "retry-after": "3" } });
      })
      .mockImplementationOnce(async () => {
        starts.push(clock);
        return new Response(Uint8Array.from(csv(Array(24).fill(7))), { status: 200 });
      })
      .mockImplementationOnce(async () => {
        starts.push(clock);
        return new Response(null, { status: 404 });
      });
    const targets = rangeTargets(range, [camera, { location_id: "02", supports_attributes: true }]);
    const options = { request, now: () => clock, wait: async (ms: number) => { clock += ms; } };
    await expect(fetchPassages(root, targets, options)).resolves.toMatchObject({ available: 1, not_found: 1 });
    expect(starts[1] - starts[0]).toBe(3000);
    expect(starts[2] - starts[1]).toBe(1000);
    expect(history(root, target).map((receipt) => receipt.status)).toEqual(["http_error", "available"]);
    await expect(fetchPassages(root, targets, options)).resolves.toMatchObject({ skipped: 2 });
    expect(request).toHaveBeenCalledTimes(3);
    request.mockResolvedValueOnce(new Response(null, { status: 429, headers: { "retry-after": "120" } }));
    await expect(fetchPassages(root, targets, { ...options, refresh: true })).resolves.toMatchObject({
      http_error: 1, stopped: expect.stringMatching("Retry-After"),
    });
    expect(request).toHaveBeenCalledTimes(4);
  });

  it("continues acquisition after legacy files without passing counts and retries them only on refresh", async () => {
    let clock = Date.parse(cap("01:30:00"));
    const targets = rangeTargets(range, [camera, ...["02", "03", "04"].map((location_id) =>
      ({ location_id, supports_attributes: true }))]);
    const request = vi.fn<typeof fetch>()
      .mockImplementationOnce(async () => new Response(Uint8Array.from(legacyNoPassingCount())))
      .mockImplementationOnce(async () => new Response(Uint8Array.from(legacyNoPassingCount())))
      .mockImplementationOnce(async () => new Response(Uint8Array.from(legacyNoPassingCount())))
      .mockImplementationOnce(async () => new Response(Uint8Array.from(csv(Array(24).fill(7)))));
    const options = { request, now: () => clock, wait: async (ms: number) => { clock += ms; } };
    await expect(fetchPassages(root, targets, options)).resolves.toMatchObject({ missing_metric: 3, available: 1, stopped: undefined });
    const before = history(root, target);
    expect(before[0]).toMatchObject({
      status: "missing_metric", http_status: 200, content_sha256: digest(legacyNoPassingCount()),
    });
    expect(selectVersion(before, cap("02:00:00"))).toMatchObject({
      selected: undefined, latest: { status: "missing_metric" },
    });
    await expect(fetchPassages(root, targets, options)).resolves.toMatchObject({ skipped: 4 });
    expect(request).toHaveBeenCalledTimes(4);

    clock += 1000;
    request.mockImplementationOnce(async () => new Response(Uint8Array.from(csv(Array(24).fill(3)))));
    await expect(fetchPassages(root, [target], { ...options, refresh: true })).resolves.toMatchObject({ available: 1 });
    clock += 1000;
    request.mockImplementationOnce(async () => new Response(Uint8Array.from(legacyNoPassingCount())));
    await expect(fetchPassages(root, [target], { ...options, refresh: true })).resolves.toMatchObject({ missing_metric: 1 });
    expect(selectVersion(history(root, target), cap("02:00:00"))).toMatchObject({
      selected: { status: "available" }, latest: { status: "missing_metric" },
    });
    expect(saveReceipt(root, target, available, cap("03:30:00"), legacyNoPassingCount(1)).status).toBe("invalid_csv");
  });

  it("imports a legacy receipt with its original timestamp and rejects mismatched hashes", () => {
    const legacy = join(root, "legacy");
    const output = join(root, "new");
    const name = `pedestrian/01_${CHART_DAY}.csv`;
    const bytes = csv(Array(24).fill(12));
    const batchEntry = {
      source_id: "passages", dataset_version: "test",
      object_path: name, source_url: sourceUrl(target), http_status: 200,
      fetched_at_jst: cap("02:00:00.123456"), content_sha256: digest(bytes),
      data_classification: "observed",
    };
    const receipt = join(legacy, "receipts/passages/test", name + ".json");
    const original = join(legacy, "originals/passages/test", name);
    mkdirSync(dirname(receipt), { recursive: true });
    mkdirSync(dirname(original), { recursive: true });
    writeJson(receipt, batchEntry);
    writeJson(join(legacy, "bronze_batch.json"), { receipts: [batchEntry] });
    writeFileSync(original, bytes);
    expect(importBronze(output, legacy, [target])).toMatchObject({ available: 1 });
    expect(importBronze(output, legacy, [target])).toMatchObject({ available: 1 });
    expect(history(output, target)).toMatchObject([{
      fetched_at_jst: batchEntry.fetched_at_jst, content_sha256: batchEntry.content_sha256,
    }]);
    writeFileSync(original, "different bytes");
    expect(() => importBronze(output, legacy, [target])).toThrow("SHA-256 differ");

    const legacyBytes = legacyNoPassingCount();
    const legacyEntry = { ...batchEntry, fetched_at_jst: cap("03:00:00"), content_sha256: digest(legacyBytes) };
    writeJson(receipt, legacyEntry);
    writeJson(join(legacy, "bronze_batch.json"), { receipts: [legacyEntry] });
    writeFileSync(original, legacyBytes);
    expect(importBronze(output, legacy, [target])).toMatchObject({ missing_metric: 1, invalid_csv: 0 });
    expect(selectVersion(history(output, target), cap("04:00:00"))).toMatchObject({
      selected: { status: "available" }, latest: { status: "missing_metric" },
    });
  });

  it("produces immutable Parquet snapshots and measures missing, counted zero and outage independently", async () => {
    const targets = rangeTargets(range, [camera, { location_id: "02", supports_attributes: true },
      { location_id: "03", supports_attributes: true }, { location_id: "04", supports_attributes: true }]);
    const [std, missing, outage] = targets;
    const mixed = [1, 1, 1, 1, 1, 0, null, ...Array(17).fill(2)];
    const first = saveReceipt(root, std, available, cap("01:23:00.000456"), csv(mixed));
    saveReceipt(root, missing, notFound, cap("01:23:00"));
    saveReceipt(root, outage, available, cap("01:23:00"), csv(Array(24).fill(0), "【お知らせ】合成障害"));
    saveReceipt(root, targets[3], available, cap("01:23:00"), legacyNoPassingCount());
    saveReceipt(root, std, available, cap("04:00:00"), csv(Array(24).fill(99)));
    const manifest = await buildPassages(root, range, targets, cap("03:00:00"));
    expect(await buildPassages(root, range, targets, cap("03:00:00"))).toBe(manifest);
    const corrected = await buildPassages(root, range, targets, cap("05:00:00"));
    expect(corrected).not.toBe(manifest);
    expect(readJson(join(dirname(corrected), "quality.json"))).toMatchObject({
      historical_content_changes: 1,
      selection: expect.arrayContaining([expect.objectContaining({
        first_available_at_jst: first.fetched_at_jst, first_seen_minutes_since_scheduled_update: 23,
      })]),
    });
    const published = dirname(manifest);
    expect(readJson(join(published, "quality.json"))).toMatchObject({
      selected_csv_files: 2,
      selection: expect.arrayContaining([expect.objectContaining({ latest: { ...history(root, targets[3])[0] } })]),
      by_period: { core_05_23: { slots: 76, missing: 58, zero_ok: 1, device_outage_notice: 19,
        missing_source_file: 19, without_selected_receipt: 19 } },
    });

    const conn = await connect([published]);
    try {
      const facts = sqlString(join(published, "fact_pedestrian_hourly.parquet"));
      const provenance = sqlString(join(published, "dim_dataset_provenance.parquet"));
      const items = await select(conn.db, `
        SELECT fact.location_id, fact.passing_count, fact.quality_flag,
          fact.fetched_at_jst = source.fetched_at_jst AS provenance_matches
        FROM read_parquet(${facts}) AS fact JOIN read_parquet(${provenance}) AS source
          USING (source_id, dataset_version)
        WHERE fact.hour_jst = 5 ORDER BY fact.location_id
      `);
      expect(items).toEqual([
        { location_id: "01", passing_count: 0, quality_flag: "ok", provenance_matches: true },
        { location_id: "02", passing_count: null, quality_flag: "missing_source_file", provenance_matches: true },
        { location_id: "03", passing_count: null, quality_flag: "device_outage_notice", provenance_matches: true },
      ]);
      expect(await select(conn.db, `
        SELECT fact.observed_at_jst, fact.fetched_at_jst, source.fetched_at_jst AS receipt_timestamp
        FROM read_parquet(${facts}) AS fact JOIN read_parquet(${provenance}) AS source
          USING (source_id, dataset_version)
        WHERE fact.location_id = '01' AND fact.hour_jst = 5
      `)).toEqual([{
        observed_at_jst: `${CHART_DAY}T05:00:00+09:00`,
        fetched_at_jst: first.fetched_at_jst,
        receipt_timestamp: first.fetched_at_jst,
      }]);
    } finally {
      conn.close();
    }

    const originalManifest = readFileSync(manifest, "utf8");
    expect(JSON.parse(originalManifest)).toMatchObject({ format: "passages-parquet-v2" });
    writeJson(manifest, { ...JSON.parse(originalManifest), tables: {} });
    await expect(buildPassages(root, range, targets, cap("03:00:00"))).rejects.toThrow("metadata");
    writeFileSync(manifest, originalManifest);

    const quality = join(published, "quality.json");
    writeFileSync(quality, readFileSync(quality, "utf8") + " ");
    await expect(buildPassages(root, range, targets, cap("03:00:00"))).rejects.toThrow("SHA-256 mismatch");
  });
});
