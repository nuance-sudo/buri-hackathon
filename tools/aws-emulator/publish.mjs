// Called only after analytics.py has verified STS and compared every table on this run.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { S3Client } from "@aws-sdk/client-s3";
import { AnalyticsStore } from "../../dist/analytics/store.js";
import { publishBundle } from "../../dist/analytics/publish.js";

const [port, directory, bundle, verifiedHash] = process.argv.slice(2);
if (!/^\d{1,5}$/.test(port) || +port < 1 || +port > 65535) throw new Error("Invalid port");
const endpoint = `https://127.0.0.1:${port}`;
const ini = readFileSync(join(directory, "emulator_credentials"), "utf8");
const accessKeyId = /^aws_access_key_id\s*=\s*(EMULATOR[0-9A-F]{12})\s*$/m.exec(ini)?.[1];
const secretAccessKey = /^aws_secret_access_key\s*=\s*([0-9A-F]{40})\s*$/m.exec(ini)?.[1];
if (!accessKeyId || !secretAccessKey) throw new Error("Invalid emulator credentials");
const client = new S3Client({
  endpoint, credentials: { accessKeyId, secretAccessKey }, region: "us-east-1",
  forcePathStyle: true, maxAttempts: 1,
});
client.middlewareStack.add(next => async args => {
  const { protocol, hostname, port: target } = args.request;
  if (`${protocol}//${hostname}:${target}` !== endpoint) throw new Error("Blocked external request");
  return next(args);
}, { step: "finalizeRequest", priority: "low", name: "loopbackOnly" });

try {
  await publishBundle(new AnalyticsStore("toyama-analytics", client), bundle, verifiedHash, null);
} finally {
  client.destroy();
}
