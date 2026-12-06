import { S3SnapshotRepositoryProvider, SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { SnapshotUnavailableError } from "../adapters/snapshot-errors.js";
import { handleAnalyticsRequest } from "./router.js";
import type { AnalyticsService } from "./types.js";

interface HttpApiEvent {
  rawPath?: string;
  rawQueryString?: string;
  queryStringParameters?: Record<string, string | undefined>;
  requestContext: { http: { method: string; path: string }; requestId?: string };
}

export function createLambdaHandler(service: AnalyticsService) {
  return (event: HttpApiEvent) => {
    const { http, requestId } = event.requestContext;
    const query = new URLSearchParams(event.rawQueryString);
    if (event.rawQueryString === undefined) {
      for (const [key, value] of Object.entries(event.queryStringParameters ?? {})) {
        if (value !== undefined) query.append(key, value);
      }
    }
    return handleAnalyticsRequest({ method: http.method, path: event.rawPath ?? http.path, query, requestId }, service);
  };
}

const bucket = process.env.SNAPSHOT_BUCKET;
export const handler = createLambdaHandler({
  sourceMode: "s3",
  provider: bucket ? new S3SnapshotRepositoryProvider(new SdkS3ObjectStore(bucket), {
    pointerKey: process.env.SNAPSHOT_POINTER_KEY,
  }) : {
    async getRepository() { throw new SnapshotUnavailableError("SNAPSHOT_BUCKET is missing"); },
  },
  allowedOrigin: process.env.ALLOWED_ORIGIN,
  logError: (error, requestId) => console.error({ requestId, error }),
});
