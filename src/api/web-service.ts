import { S3SnapshotRepositoryProvider } from "../adapters/s3-snapshot.js";
import type { DeliveryRepositoryOptions, S3ObjectStore } from "../adapters/s3-snapshot.js";
import { DataClassification } from "../contracts/enums.js";
import { createWebServer, parseWebEndpoint } from "./web-function.js";

export function startComparisonServer(store: S3ObjectStore, options: DeliveryRepositoryOptions & {
  address?: string;
  allowedOrigin?: string;
  runtime: boolean;
}) {
  const endpoint = !options.runtime && options.address === undefined
    ? { host: "127.0.0.1", port: 0 }
    : parseWebEndpoint(options.address ?? "");
  if (!options.runtime && !["127.0.0.1", "::1"].includes(endpoint.host)) {
    throw new Error("Local Web Function must bind to loopback");
  }
  const snapshots = new S3SnapshotRepositoryProvider(store, options);
  return createWebServer({
    sourceMode: "s3",
    allowedOrigin: options.allowedOrigin,
    provider: {
      async getRepository() {
        const result = await snapshots.getRepository();
        if (result.repository.snapshotMetadata.data_classification !== DataClassification.SYNTHETIC_FIXTURE) {
          throw new Error("Expected a synthetic snapshot");
        }
        return result;
      },
    },
    logError: (error, requestId) => console.error({ requestId, name: error instanceof Error ? error.name : "Unknown" }),
  }).listen(endpoint);
}
