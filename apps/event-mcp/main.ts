import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { SecretsManagerClient, GetSecretValueCommand } from "@aws-sdk/client-secrets-manager";
import { intake } from "./server.ts";

const {AWS_LAMBDA_HTTP_ENDPOINT, EVENT_BUCKET, TOKEN_SECRET_ARN} = process.env;
if (!AWS_LAMBDA_HTTP_ENDPOINT || !EVENT_BUCKET || !TOKEN_SECRET_ARN) throw Error("Missing Lambda configuration");
const endpoint = new URL("http://" + AWS_LAMBDA_HTTP_ENDPOINT);
const s3 = new S3Client({});
const secrets = new SecretsManagerClient({});
let cache: {token: string, until: number} | undefined;
async function secret() {
  if (cache && Date.now() < cache.until) return cache.token;
  const {SecretString} = await secrets.send(new GetSecretValueCommand({SecretId: TOKEN_SECRET_ARN}));
  if (!SecretString || !/^\S{32,256}$/.test(SecretString)) throw Error("Invalid secret");
  cache = {token: SecretString, until: Date.now()+60000};
  return cache.token;
}

intake(secret, async (Key, Body) => {
  try {
    await s3.send(new PutObjectCommand({Bucket: EVENT_BUCKET, Key, Body,
      IfNoneMatch: "*", ContentType: "application/json"}));
    return "saved";
  } catch (e) {
    if (e instanceof Error && e.name === "PreconditionFailed") return "duplicate";
    throw e;
  }
}).listen(Number(AWS_LAMBDA_HTTP_ENDPOINT.split(":").at(-1)), endpoint.hostname.replace(/^\[|\]$/g,""));
