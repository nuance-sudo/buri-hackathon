import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import iconv from "iconv-lite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { rangeTargets, saveReceipt } from "../src/passages/receipts.js";
import { updateToday } from "../src/passages/update-today.js";
import type { Predict } from "../src/passages/update-today.js";

const cameras = [{ location_id: "07", supports_attributes: false }];
const day = "2026-12-13";
const at = (hm: string) => Date.parse(day + "T" + hm + ":00+09:00");
const yesterday = "2026-12-12";
const [target] = rangeTargets({ from: yesterday, to: yesterday }, cameras);
const hours = Array.from({ length: 24 }, (_, h) => h + ":00");
const csv = (n: number) => iconv.encode([
  ["項目", "データ名", ...hours.map(() => "")],
  ["時間", "", ...hours], ["人流", "通行人数", ...hours.map(() => n)],
].map(row => row.join(",")).join("\r\n"), "cp932");
const header = "location_id,observed_at_jst,fetched_at_jst,passing_count\n";
const predict = vi.fn<Predict>(({ contexts, horizon }) => ({
  metadata: { model: "amazon/chronos-3-small" },
  predictions: { "07": Array.from({ length: horizon }, (_, h) => (contexts["07"].at(-1) ?? 0) + h) },
}));

describe("intraday publication", () => {
  let root: string;
  let dir: string;
  let incoming: string;
  let clock: number;
  const run = (options = {}) => updateToday({
    root, cameras, predict, now: () => clock, hourlyDir: root, offline: true, ...options,
  });
  const daily = (hm: string, n: number) => saveReceipt(root, target,
    { status: "available", http_status: 200 }, new Date(at(hm)).toISOString(), csv(n));
  const latest = () => JSON.parse(readFileSync(join(dir, "latest.json"), "utf8"));
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "pulse-today-"));
    dir = join(root, "intraday", day);
    incoming = join(root, day + ".csv");
    clock = at("12:15");
    predict.mockClear();
  });
  afterEach(() => rmSync(root, { force: true, recursive: true }));

  it("only fetches the released day, backs off after a 404 and picks up delayed delivery", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response(null, { status: 404 }))
      .mockResolvedValueOnce(new Response(new Uint8Array(csv(25))));
    const poll = () => run({ offline: false, request });
    clock = at("00:59");
    expect((await poll()).status).toBe("awaiting_measurements");
    expect(request).not.toHaveBeenCalled();
    clock = at("01:00");
    expect((await poll()).status).toBe("awaiting_measurements");
    clock = at("01:59");
    expect((await poll()).status).toBe("awaiting_measurements");
    expect(request).toHaveBeenCalledTimes(1);
    expect(String(request.mock.calls[0][0])).toContain("07_20261212.csv");
    expect(predict).not.toHaveBeenCalled();
    clock = at("02:00");
    expect((await poll()).status).toBe("published");
    expect(latest().rows[0]).toEqual({ location_id: "07", target_at_jst: day + "T03:00:00+09:00", predicted_count: 28 });
    expect((await poll()).status).toBe("unchanged");
    expect(request).toHaveBeenCalledTimes(2);
    expect(predict).toHaveBeenCalledTimes(1);
  });

  it("still uses local measurements on a rate limit and signals the watcher to stop network calls", async () => {
    const request = vi.fn<typeof fetch>().mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "Retry-After": "7200" } }),
    );
    const onWarning = vi.fn();
    writeFileSync(incoming, header + "07,2026-12-13T11:00:00+09:00,2026-12-13T12:01:00+09:00,29");
    expect(await run({ offline: false, request, onWarning })).toMatchObject({
      status: "published", daily_received: 0, today_observations: 1,
    });
    expect(onWarning).toHaveBeenCalledWith(expect.stringContaining("Rate limit"), true);
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("keeps only future hours, selects the as-of receipt and never rewrites an earlier issue", async () => {
    daily("01:05", 3);
    daily("13:00", 40);
    const first = await run();
    expect(first.status).toBe("published");
    if (!("id" in first)) throw new Error("Expected an archived issue");
    const old = join(dir, first.id + ".json");
    const archive = readFileSync(old, "utf8");
    expect(latest().rows).toHaveLength(11);
    expect(latest().rows[0].predicted_count).toBe(16);
    writeFileSync(incoming, header +
      "07,2026-12-13T09:00:00+09:00,2026-12-13T10:05:00+09:00,0\n" +
      "07,2026-12-13T11:00:00+09:00,2026-12-13T12:05:00+09:00,12\n" +
      "07,2026-12-13T11:00:00+09:00,2026-12-13T13:05:00+09:00,99\n");
    expect((await run()).status).toBe("published");
    const input = predict.mock.calls[1][0];
    expect(input.contexts["07"]).toHaveLength(672);
    expect(input.contexts["07"].slice(-3)).toEqual([0, null, 12]);
    expect(input.horizon).toBe(12);
    expect(latest().rows[0].predicted_count).toBe(13);
    clock = at("13:06");
    expect((await run()).status).toBe("published");
    expect(predict.mock.calls[2][0].contexts["07"].at(-13)).toBe(40);
    expect(latest().rows[0].predicted_count).toBe(101);
    rmSync(incoming);
    expect((await run()).status).toBe("unchanged");
    expect(readFileSync(old, "utf8")).toBe(archive);
    expect(readdirSync(dir)).toHaveLength(4);
  });

  it("preserves the last issue on a model error or inconsistent correction", async () => {
    daily("01:10", 30);
    const line = "07,2026-12-13T10:00:00+09:00,2026-12-13T11:01:00+09:00,";
    writeFileSync(incoming, header + line + "5");
    await run();
    const original = latest();
    writeFileSync(incoming, header + line + "6");
    await expect(run()).rejects.toThrow("Conflicting");
    writeFileSync(incoming, header + line.replace("11:01", "12:01") + "6");
    await expect(run({ predict: () => ({ metadata: { model: "amazon/chronos-3-mini" }, predictions: {} }) }))
      .rejects.toThrow("Expected Chronos-3 Small");
    await expect(run({ predict: () => ({ metadata: { model: "amazon/chronos-3-small" }, predictions: { "07": [] } }) }))
      .rejects.toThrow("length");
    expect(latest()).toEqual(original);
  });

  it("excludes an hour that starts during inference and stops after 23 JST", async () => {
    daily("01:00", 30);
    clock = at("21:59");
    await run({ predict: (input: Parameters<Predict>[0]) => { clock = at("22:00"); return predict(input); } });
    expect(latest().rows).toHaveLength(1);
    expect(latest().rows[0].target_at_jst).toBe(day + "T23:00:00+09:00");
    clock = at("23:00");
    expect((await run()).status).toBe("day_finished");
    expect(predict).toHaveBeenCalledTimes(1);
  });
});
