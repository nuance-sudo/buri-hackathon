import { gunzipSync } from "node:zlib";
import { expect, it, vi } from "vitest";
import type { AnalyticsRepository } from "../src/adapters/ports.js";
import { createMapCache } from "../src/api/map-cache.js";

function fixture(version: string) {
  const listLocations = vi.fn(async () => ({ items: [], padding: "a".repeat(2000) }));
  const empty = async () => ({ items: [] });
  const repository = {
    listLocations, listPedestrianDates: async () => ({ items: [{ observedDateJst: "2026-12-20", validLocationCount: 1 }] }),
    getTramNetwork: empty, getPedestrianCounts: empty, getWeatherHourly: empty, getTransitStopHourly: empty,
  } as unknown as AnalyticsRepository;
  return {
    etag: version, close: vi.fn(async () => {}), listLocations,
    service: {
      provider: { getRepository: async () => ({ version, repository }) },
      getForecast: async () => ({ days: [], version }), sourceMode: "s3" as const,
    },
  };
}

it("shares initialization and gzip per generation and retires only after the last reader", async () => {
  const first = fixture("first");
  const second = fixture("second");
  let time = 0;
  const check = vi.fn(async (etag?: string) => etag ? second : first);
  const acquire = createMapCache(check, vi.fn(), () => time);
  const [a, b] = await Promise.all([acquire(), acquire()]);
  expect(check).toHaveBeenCalledTimes(1);
  const read = (lease: typeof a) => lease.run("/map-bootstrap", new URLSearchParams(), true);
  const [x, y] = await Promise.all([read(a), read(b)]);
  expect(x.statusCode).toBe(200);
  expect(x.headers["content-encoding"]).toBe("gzip");
  expect(x.body).toBe(y.body);
  expect(first.listLocations).toHaveBeenCalledTimes(1);
  expect((await a.run("/map-bootstrap", new URLSearchParams("foo=1"), true)).statusCode).toBe(400);
  const raw = await b.run("/map-bootstrap", new URLSearchParams(), false);
  expect(raw.headers["content-encoding"]).toBeUndefined();
  expect(raw.body.equals(gunzipSync(x.body))).toBe(true);
  time = 60_000;
  const c = await acquire();
  expect(check).toHaveBeenLastCalledWith("first");
  expect(JSON.parse(gunzipSync((await read(c)).body).toString()).forecast.version).toBe("second");
  expect((await read(a)).headers["x-snapshot-version"]).toBe("first");
  await a.release();
  expect(first.close).not.toHaveBeenCalled();
  await b.release();
  expect(first.close).toHaveBeenCalledTimes(1);
  await c.release();
  expect(second.close).not.toHaveBeenCalled();
});

it("retries uncached failures, keeps the verified version on poll failure and uses fixed data at startup", async () => {
  const fixed = fixture("fixed");
  fixed.listLocations.mockRejectedValueOnce(new Error("failed"));
  const fallback = vi.fn(async () => fixed);
  const check = vi.fn(async () => { throw new Error("unavailable"); });
  let time = 0;
  const acquire = createMapCache(check, fallback, () => time);
  const lease = await acquire();
  const read = () => lease.run("/map-bootstrap", new URLSearchParams(), true);
  expect((await read()).statusCode).toBeGreaterThanOrEqual(500);
  const good = await read();
  expect(good.statusCode).toBe(200);
  time += 60_001;
  const next = await acquire();
  expect((await next.run("/map-bootstrap", new URLSearchParams(), true)).body).toBe(good.body);
  expect(check).toHaveBeenCalledTimes(2);
  expect(fallback).toHaveBeenCalledTimes(1);
  await lease.release();
  await next.release();
});
