import { S3SnapshotRepositoryProvider, SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { SnapshotUnavailableError } from "../adapters/snapshot-errors.js";
import { checkPreviewAccess } from "./preview-auth.js";
import type { PreviewJwt } from "./preview-auth.js";
import { handleAnalyticsRequest } from "./router.js";
import type { AnalyticsService } from "./types.js";

interface HttpApiEvent {
  headers?: Record<string, string>;
  rawPath?: string;
  rawQueryString?: string;
  queryStringParameters?: Record<string, string | undefined>;
  requestContext: {
    http: { method: string; path: string };
    requestId?: string;
    authorizer?: { jwt?: PreviewJwt };
  };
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
const analytics = createLambdaHandler({
  sourceMode: "s3",
  provider: bucket ? new S3SnapshotRepositoryProvider(new SdkS3ObjectStore(bucket), {
    pointerKey: process.env.SNAPSHOT_POINTER_KEY,
    fixedVersion: process.env.SNAPSHOT_VERSION,
  }) : {
    async getRepository() { throw new SnapshotUnavailableError("SNAPSHOT_BUCKET is missing"); },
  },
  allowedOrigin: process.env.ALLOWED_ORIGIN,
  logError: (error, requestId) => console.error({ requestId, error }),
});

export async function handler(event: HttpApiEvent) {
  const clientId = process.env.PREVIEW_CLIENT_ID;
  if (process.env.SNAPSHOT_VERSION !== undefined || clientId !== undefined) {
    const statusCode = checkPreviewAccess(
      event.headers?.origin,
      event.requestContext.authorizer?.jwt,
      process.env.ALLOWED_ORIGIN,
      clientId,
    );
    if (statusCode) return {
      statusCode,
      headers: { "cache-control": "no-store", "content-type": "application/json" },
      body: JSON.stringify({ error: { code: "PREVIEW_ACCESS", message: "Preview access unavailable" } }),
    };
  }
  return analytics(event);
}
