import { afterEach, expect, it, vi } from "vitest";
import { zipSync } from "fflate";
import { digest, openToyamaArchive } from "../src/api/toyama-archive.js";
import { handler } from "../src/api/toyama-lambda.js";
import { createLambdaHandler } from "../src/api/lambda.js";
import type { AnalyticsRepository } from "../src/adapters/ports.js";
import { SnapshotIntegrityError } from "../src/adapters/snapshot-errors.js";

afterEach(() => vi.unstubAllEnvs());

it("rejects untrusted bytes and unsafe part names before writing files", async () => {
  const zip = zipSync({ "_fabric_export_manifest.json": Buffer.from(JSON.stringify({
    tables: { dim_dataset_provenance: { files: { "tables/dim_dataset_provenance/part-../../escape.parquet": "" } } },
  })) });
  await expect(openToyamaArchive(zip, "0".repeat(64))).rejects.toThrow(SnapshotIntegrityError);
  await expect(openToyamaArchive(zip, digest(zip))).rejects.toThrow("Invalid Parquet path");
});

it.each(["/forecast", "/locations", "/pedestrian-counts"])("fails closed on %s before loading the archive", async path => {
  const origin = "https://preview.example.test";
  vi.stubEnv("ALLOWED_ORIGIN", origin);
  vi.stubEnv("PREVIEW_CLIENT_ID", "test");
  const requestContext = { http: { method: "GET", path } };
  expect((await handler({ requestContext, headers: { origin } })).statusCode).toBe(401);
  expect((await handler({ requestContext })).statusCode).toBe(403);
});

it("only serves the forecast in the configured API and checks the query first", async () => {
  const getRepository = vi.fn(async () => ({ version: "test", repository: {} as AnalyticsRepository }));
  const service = { sourceMode: "s3" as const, provider: { getRepository } };
  const event = { requestContext: { http: { method: "GET", path: "/forecast" } } };
  const read = createLambdaHandler({ ...service, getForecast: async () => ({ days: [] }) });
  expect((await createLambdaHandler(service)(event)).statusCode).toBe(404);
  expect((await read({ ...event, rawQueryString: "file=anything" })).statusCode).toBe(400);
  expect(getRepository).not.toHaveBeenCalled();
  const response = await read(event);
  expect(response.headers["x-snapshot-version"]).toBe("test");
  expect(JSON.parse(response.body)).toEqual({ days: [] });
});
