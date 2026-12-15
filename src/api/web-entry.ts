// Comparison target for a separate, IAM-authenticated endpoint serving synthetic inputs only.
import { SdkS3ObjectStore } from "../adapters/s3-snapshot.js";
import { startComparisonServer } from "./web-service.js";

const { SNAPSHOT_BUCKET, SNAPSHOT_VERSION, SNAPSHOT_POINTER_KEY, ALLOWED_ORIGIN,
  AWS_LAMBDA_HTTP_ENDPOINT, AWS_LAMBDA_METADATA_API, AWS_LAMBDA_METADATA_TOKEN } = process.env;
if (!AWS_LAMBDA_METADATA_API || !AWS_LAMBDA_METADATA_TOKEN) {
  throw new Error("The Web Function ZIP requires a Lambda runtime");
}
if (!SNAPSHOT_BUCKET || process.env.PREVIEW_CLIENT_ID !== undefined || process.env.TOYAMA_SHA256 !== undefined) {
  throw new Error("A separate synthetic snapshot bucket is required");
}
startComparisonServer(new SdkS3ObjectStore(SNAPSHOT_BUCKET), {
  address: AWS_LAMBDA_HTTP_ENDPOINT ?? "",
  allowedOrigin: ALLOWED_ORIGIN,
  pointerKey: SNAPSHOT_POINTER_KEY,
  fixedVersion: SNAPSHOT_VERSION,
  runtime: true,
});
