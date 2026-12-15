import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { collectDay } from "../src/analytics/collect.js";
import type { BronzeStore } from "../src/analytics/collect.js";
import { digest, sourceUrl } from "../src/passages/receipts.js";
import type { Target } from "../src/passages/receipts.js";

const csv = readFileSync("data/fixtures/synthetic/lakehouse/pedestrian/01_2026-05-01.csv");
const DATE = "2026-05-01";
const NOW = Date.parse("2026-05-02T00:00:00Z"); // after 01:00 JST on the next day
const target = (id: string): Target => ({ date: DATE, camera: { location_id: id, supports_attributes: true } });

function memoryStore() {
  const objects = new Map<string, Uint8Array>();
  const store: BronzeStore = {
    list: async (prefix) => [...objects.keys()].filter((key) => key.startsWith(prefix)).sort(),
    getObject: async (key) => {
      const bytes = objects.get(key);
      if (!bytes) throw new Error(`Missing ${key}`);
      return bytes;
    },
    putImmutable: vi.fn(async (key, bytes) => {
      if (objects.has(key)) throw new Error(`Exists ${key}`);
      objects.set(key, bytes);
    }),
  };
  return { objects, store };
}

function source(status: number, body?: Uint8Array) {
  return vi.fn(async () => new Response(body && status === 200 ? Uint8Array.from(body) : null, { status }));
}

const options = (request: typeof fetch, extra = {}) => ({ request, now: () => NOW, wait: async () => {}, ...extra });
const keys = (objects: Map<string, Uint8Array>, part: string) => [...objects.keys()].filter((key) => key.includes(part));

describe("collectDay", () => {
  it("records a 404, then the later arrival, then skips the completed target", async () => {
    const { objects, store } = memoryStore();
    const missing = await collectDay(store, [target("01")], options(source(404)));
    expect(missing).toMatchObject({ not_found: 1, originalsSaved: 0, receiptsSaved: 1 });

    const requestLate = source(200, csv);
    const arrived = await collectDay(store, [target("01"), target("02")], options(requestLate, {
      retryMissingOnly: true, now: () => NOW + 1000,
    }));
    expect(requestLate).toHaveBeenCalledTimes(1);
    expect(arrived).toMatchObject({ available: 1, originalsSaved: 1, receiptsSaved: 1 });
    expect(keys(objects, "bronze/receipts/2026-05-01/01/")).toHaveLength(2);
    expect(objects.has(`bronze/originals/${digest(csv)}.csv`)).toBe(true);

    const request = source(500);
    const again = await collectDay(store, [target("01")], options(request));
    expect(again).toMatchObject({ skipped: 1, originalsSaved: 0, receiptsSaved: 0 });
    expect(request).not.toHaveBeenCalled();
  });

  it("adds a correction receipt and original with refresh", async () => {
    const { objects, store } = memoryStore();
    await collectDay(store, [target("01")], options(source(200, csv)));
    const corrected = readFileSync("data/fixtures/synthetic/lakehouse/pedestrian/01_2026-05-04.csv");
    const result = await collectDay(store, [target("01")], options(source(200, corrected), {
      refresh: true, now: () => NOW + 60_000,
    }));
    expect(result.available).toBe(1);
    expect(result.originalsSaved).toBe(1);
    expect(result.receiptsSaved).toBe(1);
    expect(keys(objects, "bronze/originals/")).toHaveLength(2);
    expect(keys(objects, "bronze/receipts/")).toHaveLength(2);
  });

  it("rejects a damaged stored original before fetching", async () => {
    const { objects, store } = memoryStore();
    await collectDay(store, [target("01")], options(source(200, csv)));
    objects.set(`bronze/originals/${digest(csv)}.csv`, Buffer.from("tampered"));
    const request = source(200, csv);
    await expect(collectDay(store, [target("01")], options(request))).rejects.toThrow(/Damaged stored original/);
    expect(request).not.toHaveBeenCalled();
  });

  it("persists work done before a budget stop and resumes with the rest", async () => {
    const { objects, store } = memoryStore();
    const targets = [target("01"), target("02")];
    const first = source(200, csv);
    const stopped = await collectDay(store, targets, options(first, { deadlineMs: NOW + 15_000 }));
    expect(stopped.stopped).toMatch(/budget/);
    expect(first).toHaveBeenCalledTimes(1);
    expect(keys(objects, "bronze/receipts/2026-05-01/01/")).toHaveLength(1);
    expect(keys(objects, "bronze/receipts/2026-05-01/02/")).toHaveLength(0);

    const second = source(200, csv);
    const resumed = await collectDay(store, targets, options(second));
    expect(resumed.skipped).toBe(1);
    expect(second).toHaveBeenCalledTimes(1);
    expect(second).toHaveBeenCalledWith(sourceUrl(target("02")), expect.anything());
    expect(keys(objects, "bronze/receipts/2026-05-01/02/")).toHaveLength(1);
  });
});
