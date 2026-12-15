import { describe, expect, it, vi } from "vitest";
import { MonthCache } from "../apps/web/src/api/month-cache.js";

interface Deferred<T> {
  readonly promise: Promise<T>;
  readonly resolve: (value: T) => void;
  readonly reject: (reason?: unknown) => void;
}

function createDeferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

describe("MonthCache", () => {
  it("retains at most 3 completed months in LRU order", async () => {
    const fetchMonth = vi.fn(async (month: string) => `payload:${month}`);
    const cache = new MonthCache(fetchMonth);

    await cache.read("2026-01");
    await cache.read("2026-02");
    await cache.read("2026-03");
    // Refresh 2026-01 so 2026-02 becomes the least recently used entry.
    await cache.read("2026-01");
    await cache.read("2026-04");

    expect(fetchMonth).toHaveBeenCalledTimes(4);

    await cache.read("2026-01");
    await cache.read("2026-03");
    await cache.read("2026-04");
    expect(fetchMonth).toHaveBeenCalledTimes(4);

    await cache.read("2026-02");
    expect(fetchMonth).toHaveBeenCalledTimes(5);
  });

  it.each(["reject", "throw"])("retries if the load fails (%s)", async mode => {
    const load = vi.fn(async () => "ok").mockImplementationOnce(() => {
      if (mode === "throw") throw new Error("offline");
      return Promise.reject(new Error("offline"));
    });
    const cache = new MonthCache(load);
    const first = cache.read("2026-01");
    expect(cache.read("2026-01")).toBe(first);
    await expect(first).rejects.toThrow("offline");
    await expect(cache.read("2026-01")).resolves.toBe("ok");
  });

  it.each(["resolve", "reject"])("aborts and ignores stale requests after clearing (%s)", async mode => {
    const old = createDeferred<string>();
    const fresh = createDeferred<string>();
    const load = vi.fn((_month: string, _signal: AbortSignal) => fresh.promise)
      .mockReturnValueOnce(Promise.resolve("cached"))
      .mockReturnValueOnce(old.promise);
    const cache = new MonthCache(load);
    await cache.read("2025-12");
    const pending = cache.read("2026-01");
    cache.clear();
    expect(load.mock.calls[1][1].aborted).toBe(true);
    const next = cache.read("2026-01");
    if (mode === "resolve") {
      old.resolve("stale");
      await pending;
    } else {
      old.reject(new Error("offline"));
      await expect(pending).rejects.toThrow("offline");
    }
    expect(cache.read("2026-01")).toBe(next);
    fresh.resolve("new");
    await expect(next).resolves.toBe("new");
    await expect(cache.read("2025-12")).resolves.toBe("new");
    expect(load).toHaveBeenCalledTimes(4);
  });
});
