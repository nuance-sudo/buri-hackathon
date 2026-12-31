import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { CognitoJwtVerifier } from "aws-jwt-verify";
import { createMapServer } from "./map-web.js";
import { createMapCache, type MapSource } from "./map-cache.js";
import { loadArchive } from "./map-archive.js";
import { parseWebEndpoint } from "./web-function.js";

const { USER_POOL_ID, PREVIEW_CLIENT_ID, ALLOWED_ORIGIN, DAILY_KEY, SNAPSHOT_BUCKET,
  AWS_LAMBDA_HTTP_ENDPOINT, AWS_LAMBDA_METADATA_TOKEN, AWS_LAMBDA_METADATA_API } = process.env;
if (!AWS_LAMBDA_METADATA_TOKEN || !AWS_LAMBDA_METADATA_API || !USER_POOL_ID || !PREVIEW_CLIENT_ID ||
    !ALLOWED_ORIGIN || !SNAPSHOT_BUCKET) throw new Error("Missing public map configuration");

const verifier = CognitoJwtVerifier.create({
  userPoolId: USER_POOL_ID, clientId: PREVIEW_CLIENT_ID, tokenUse: "access", scope: "toyama-preview/read",
});
const s3 = new S3Client({});
function source(archive: Awaited<ReturnType<typeof loadArchive>>, etag?: string): MapSource {
  return {
    etag, close: archive.close,
    service: {
      sourceMode: "s3", provider: { getRepository: async () => archive },
      getForecast: async () => archive.forecast,
      logError: (error, requestId) => console.error({ requestId, name: error instanceof Error ? error.name : "unknown" }),
    },
  };
}
const acquire = createMapCache(async etag => {
  if (!DAILY_KEY) return;
  const result = await s3.send(new GetObjectCommand({
    Bucket: SNAPSHOT_BUCKET, Key: DAILY_KEY, IfNoneMatch: etag,
  })).catch(error => {
    if (error?.$metadata?.httpStatusCode !== 304) throw error;
  });
  if (!result) return;
  const sha = result.Metadata?.sha256;
  if (!result.Body || !sha || !/^[a-f0-9]{64}$/.test(sha) || !result.ETag) throw new Error("Invalid daily archive");
  return source(await loadArchive({ bytes: await result.Body.transformToByteArray(), sha }), result.ETag);
}, async () => source(await loadArchive()));

const Bucket = process.env.EVENT_BUCKET;
createMapServer({
  origin: ALLOWED_ORIGIN, verify: token => verifier.verify(token), acquire,
  readEvents: Bucket ? async () => {
    const { Body } = await s3.send(new GetObjectCommand({ Bucket, Key: "events/derived/map-events.json" }));
    if (!Body) throw Error("Missing event feed");
    return Body.transformToString();
  } : undefined,
})
  .listen(parseWebEndpoint(AWS_LAMBDA_HTTP_ENDPOINT ?? ""));
