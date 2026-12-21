import { gzipSync } from "node:zlib";
import { randomUUID } from "node:crypto";
import { handleAnalyticsRequest } from "./router.js";
import type { AnalyticsService } from "./types.js";

export interface MapSource {
  service: AnalyticsService;
  etag?: string;
  close(): Promise<void>;
}

function generation(source: MapSource) {
  let readers = 0;
  let retired = false;
  async function render(path: string, query: URLSearchParams, gzip: boolean) {
    const result = await handleAnalyticsRequest({
      method: "GET", path, query, requestId: randomUUID(),
    }, source.service);
    const compress = gzip && result.body.length > 1024;
    if (compress) result.headers["content-encoding"] = "gzip";
    return { ...result, body: compress ? gzipSync(result.body) : Buffer.from(result.body) };
  }
  let bootstrap: ReturnType<typeof render> | undefined;
  function run(path: string, query: URLSearchParams, gzip: boolean) {
    // Never cache arbitrary paths, parameters, errors, or authentication decisions.
    if (!gzip || path !== "/map-bootstrap" || query.size) return render(path, query, gzip);
    return bootstrap ??= render(path, query, gzip).then(result => {
      if (result.statusCode !== 200) bootstrap = undefined;
      return result;
    }).catch(error => { bootstrap = undefined; throw error; });
  }
  async function dispose() {
    if (retired && readers === 0) {
      try { await source.close(); } catch { console.error("Could not close retired map archive"); }
    }
  }
  return {
    etag: source.etag,
    retire() { retired = true; return dispose(); },
    acquire() {
      readers++;
      return { run, release() { readers--; return dispose(); } };
    },
  };
}

export function createMapCache(check: (etag?: string) => Promise<MapSource | undefined>,
  fixed: () => Promise<MapSource>, now = Date.now) {
  let active: ReturnType<typeof generation> | undefined;
  let pending: Promise<void> | undefined;
  let next = 0;
  async function refresh() {
    let source: MapSource | undefined;
    try { source = await check(active?.etag); }
    catch (error) { console.error("Map refresh failed", error instanceof Error ? error.name : "unknown"); }
    if (!active && !source) source = await fixed();
    if (source) {
      const old = active;
      active = generation(source);
      await old?.retire();
    }
    next = now() + 60_000;
  }
  return async () => {
    if (!active || now() >= next) pending ??= refresh().finally(() => { pending = undefined; });
    if (pending) await pending;
    return active!.acquire();
  };
}
