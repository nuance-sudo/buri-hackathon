import { GetSecretValueCommand, SecretsManagerClient } from "@aws-sdk/client-secrets-manager";
import { checkPreviewAccess } from "./preview-auth.js";
import { S3SnapshotRepositoryProvider, SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { SnapshotUnavailableError } from "../adapters/snapshot-errors.js";
import { handleAnalyticsRequest } from "./router.js";
import type { AnalyticsService } from "./types.js";

interface HttpApiEvent {
  headers?: Record<string, string>;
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

const secretArn = process.env.TEAM_SECRET_ARN;
let cached: { value: string; expires: number } | undefined;

async function readTeamCode() {
  if (cached && cached.expires > Date.now()) return cached.value;
  const client = new SecretsManagerClient({});
  const { SecretString } = await client.send(new GetSecretValueCommand({ SecretId: secretArn }));
  if (!SecretString) throw new Error("Preview access unavailable");
  cached = { value: SecretString, expires: Date.now() + 60_000 };
  return SecretString;
}

export async function handler(event: HttpApiEvent) {
  if (process.env.SNAPSHOT_VERSION || secretArn) {
    const statusCode = await checkPreviewAccess(event.headers ?? {}, process.env.ALLOWED_ORIGIN ?? "", readTeamCode);
    if (statusCode) return {
      statusCode,
      headers: { "cache-control": "no-store", "content-type": "application/json" },
      body: JSON.stringify({ error: { code: "PREVIEW_ACCESS", message: "Preview access unavailable" } }),
    };
  }
  return analytics(event);
}
