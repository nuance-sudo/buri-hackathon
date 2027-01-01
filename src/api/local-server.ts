import { conversationRequest, type Models } from "../conversation/router.js";
import { randomUUID } from "node:crypto";
import { readFile, realpath, stat } from "node:fs/promises";
import { createServer } from "node:http";
import type { ServerResponse } from "node:http";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { CRS, SCHEMA_VERSION, TIMEZONE } from "../contracts/constants.js";
import type { SnapshotMetadata } from "../adapters/ports.js";
import { extensionArgs, loadLocalExtensions } from "../adapters/local-extensions.js";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import { DuckDBParquetAdapter } from "../adapters/duckdb-local.js";
import { FileSnapshotObjectStore } from "../adapters/local-snapshot-store.js";
import { S3SnapshotRepositoryProvider } from "../adapters/s3-snapshot.js";
import { SnapshotIntegrityError, SnapshotUnavailableError } from "../adapters/snapshot-errors.js";
import { ANALYTICS_PATHS, handleAnalyticsRequest } from "./router.js";
import type { AnalyticsService } from "./types.js";
import { readLocalForecast } from "./local-forecast.js";
import { openToyamaArchive } from "./toyama-archive.js";

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  mjs: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  svg: "image/svg+xml",
  png: "image/png",
  wasm: "application/wasm",
  gguf: "application/octet-stream",
  woff2: "font/woff2",
  json: "application/json; charset=utf-8",
};

async function serveAsset(path: string, root: string, response: ServerResponse): Promise<boolean> {
  const voice = /^\/assets\/chibi-asr(?:-v2)?\/(?:LICENSE|NOTICE\.txt|model\.gguf|js\/(?:asr(?:-v2)?|load|catalog|fetch)\.mjs|dist\/asr(?:-v2)?\/web\/(?:simd|relaxed)\/chibi_asr(?:_v2)?(?:\.js|_bg\.wasm))$/.test(path);
  if (!voice && path !== "/" && !/^\/assets\/[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*\.(?:js|mjs|css|svg|png|woff2|json)$/.test(path)) return false;
  const file = path === "/" ? "index.html" : path.slice(1);
  try {
    const target = await realpath(resolve(root, file));
    const local = relative(root, target);
    if (isAbsolute(local) || local === ".." || local.startsWith(".." + sep) || !(await stat(target)).isFile()) return false;
    const body = await readFile(target);
    response.writeHead(200, {
      "cross-origin-opener-policy": "same-origin",
      "cross-origin-embedder-policy": "require-corp",
      "content-type": CONTENT_TYPES[file.split(".").at(-1)!] ?? "text/plain; charset=utf-8",
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    }).end(body);
    return true;
  } catch (error) {
    if (error instanceof Error && "code" in error && ["ENOENT", "ENOTDIR"].includes(String(error.code))) return false;
    throw error;
  }
}

export async function startLocalServer(service: AnalyticsService, options: { conversation?: Models; port?: number; webRoot?: string; forecastRoot?: string } = {}) {
  const webRoot = options.webRoot ? await realpath(options.webRoot) : undefined;
  const server = createServer(async (request, response) => {
    const requestId = randomUUID();
    const [path, ...query] = (request.url ?? "/").split("?");
    if (path === "/conversation" && webRoot) {
      await conversationRequest(request, response, options.conversation);
      return;
    }
    if (path === "/forecast" && !service.getForecast) {
      const headers = {
        "content-type": "application/json; charset=utf-8",
        "x-content-type-options": "nosniff",
        "cache-control": "no-store",
      };
      const fail = (status: number, code: string, message: string) => {
        response.writeHead(status, headers).end(JSON.stringify({ error: { code, message }, requestId }));
      };
      if (request.method !== "GET") {
        response.setHeader("allow", "GET");
        fail(405, "METHOD_NOT_ALLOWED", "Use GET for the local forecast.");
      } else if (query.some(Boolean)) {
        fail(400, "INVALID_QUERY_PARAMETER", "The local forecast accepts no query parameters.");
      } else {
        try {
          const forecast = await readLocalForecast(options.forecastRoot);
          response.writeHead(200, headers).end(JSON.stringify(forecast));
        } catch (error) {
          service.logError?.(error, requestId);
          fail(500, "SNAPSHOT_INTEGRITY_ERROR", "予測の保存データを読み込めませんでした。");
        }
      }
      return;
    }
    try {
      if (webRoot && request.method === "GET" && !ANALYTICS_PATHS.includes(path) &&
          await serveAsset(path, webRoot, response)) return;
    } catch (error) {
      service.logError?.(error, requestId);
    }
    const result = await handleAnalyticsRequest({
      method: request.method ?? "GET", path, query: new URLSearchParams(query.join("?")), requestId,
    }, service);
    response.writeHead(result.statusCode, result.headers).end(result.body);
  });
  await new Promise<void>((ready, reject) => {
    server.once("error", reject);
    server.listen(options.port ?? 0, "127.0.0.1", () => {
      server.off("error", reject);
      ready();
    });
  });
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Expected a loopback port");
  return { server, origin: `http://127.0.0.1:${address.port}` };
}

function checkMetadata({ timezone, crs, schema_version }: SnapshotMetadata) {
  if (timezone !== TIMEZONE || crs !== CRS || schema_version !== SCHEMA_VERSION) {
    throw new SnapshotIntegrityError("Local snapshot metadata differs from the data contract");
  }
}

export async function startLocalCli(args: string[]) {
  const { values } = parseArgs({ args, options: {
    ...extensionArgs,
    source: { type: "string" }, format: { type: "string", default: "duckdb" },
    version: { type: "string" }, sha256: { type: "string" },
    port: { type: "string", default: "4174" }, web: { type: "string" },
    "forecast-root": { type: "string" },
  } });
  const { source, format, port, web, sha256 } = values;
  if (!source || (format !== "duckdb" && format !== "delivery" && format !== "fabric" && format !== "archive")) {
    throw new Error("Usage: npm run api:local -- --source PATH [--format duckdb|fabric|delivery|archive] [--sha256 SHA256 (archive only)] [--port PORT] [--web DIR] [--forecast-root DIR]");
  }
  if (!/^[0-9]+$/.test(port!) || Number(port) > 65535) throw new Error("Port must be an integer from 0 to 65535");
  if (format === "archive") {
    if (!sha256 || !/^[0-9a-f]{64}$/.test(sha256)) throw new Error("--sha256 must be a lowercase 64-character hex digest");
    if (values.version !== undefined) throw new Error("--version cannot be used with --format archive");
    if (values["forecast-root"] !== undefined || Object.keys(extensionArgs).some((name) => Object.hasOwn(values, name))) {
      throw new Error("--forecast-root and extension arguments cannot be used with --format archive");
    }
    const archive = await openToyamaArchive(await readFile(source), sha256);
    const version = `toyama-${sha256.slice(0, 16)}`;
    try {
      checkMetadata(archive.metadata);
      const local = await startLocalServer({
        sourceMode: "local-duckdb",
        provider: { async getRepository() { return { version, repository: archive.repository }; } },
        getForecast: async () => archive.forecast,
      }, { port: Number(port), webRoot: web });
      local.server.once("close", () => { void archive.close(); });
      return local;
    } catch (error) {
      await archive.close();
      throw error;
    }
  }
  if (sha256 !== undefined) throw new Error("--sha256 is only valid with --format archive");
  const version = values.version ?? "local";
  if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(version)) throw new Error("Invalid local snapshot version");
  const extensions = format === "delivery" ? undefined : await loadLocalExtensions(values);
  let repository: DuckDBParquetAdapter | undefined;
  const provider = format === "delivery"
    ? new S3SnapshotRepositoryProvider(new FileSnapshotObjectStore(source))
    : {
      async getRepository() {
        try {
          repository ??= format === "fabric" ? new FabricLakehouseSnapshotAdapter(source, extensions)
            : new DuckDBParquetAdapter(source, undefined, extensions);
          checkMetadata(repository.snapshotMetadata);
          return { version, repository };
        } catch (cause) {
          if (cause instanceof Error && "code" in cause && cause.code === "ENOENT") {
            throw new SnapshotUnavailableError("Local Parquet snapshot is missing", { cause });
          }
          if (cause instanceof SyntaxError) throw new SnapshotIntegrityError("Local manifest is invalid", { cause });
          throw cause;
        }
      },
    };
  const local = await startLocalServer({
    provider, sourceMode: format === "delivery" ? "local-delivery" : "local-duckdb",
    allowedOrigin: process.env.ALLOWED_ORIGIN,
    logError: (error, requestId) => console.error({ requestId, error }),
  }, { port: Number(port), webRoot: web, forecastRoot: values["forecast-root"] });
  local.server.once("close", () => { void repository?.close(); });
  return local;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const { server, origin } = await startLocalCli(process.argv.slice(2));
  console.log(origin);
  const close = () => server.close();
  process.once("SIGTERM", close);
  process.once("SIGINT", close);
}
