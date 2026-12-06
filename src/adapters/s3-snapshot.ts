import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { DeliverySnapshotAdapter, POINTER_KEY, manifestKey, parsePointer } from "./delivery-repository.js";
import type { S3ObjectStore } from "./delivery-repository.js";
import { SnapshotUnavailableError } from "./snapshot-errors.js";

export type { S3ObjectStore } from "./delivery-repository.js";
export { SnapshotIntegrityError, SnapshotUnavailableError } from "./snapshot-errors.js";

export class SdkS3ObjectStore implements S3ObjectStore {
  constructor(private readonly bucket: string, private readonly client: S3Client = new S3Client({})) {}

  async getObject(key: string): Promise<Uint8Array> {
    try {
      const object = await this.client.send(new GetObjectCommand({ Bucket: this.bucket, Key: key }));
      if (!object.Body) throw new SnapshotUnavailableError("S3 snapshot object is empty");
      return await object.Body.transformToByteArray();
    } catch (cause) {
      if (isMissingObject(cause)) throw new SnapshotUnavailableError("S3 snapshot object is missing", { cause });
      throw cause;
    }
  }
}

function isMissingObject(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  if ("name" in error && (error.name === "NoSuchKey" || error.name === "NotFound" || error.name === "NoSuchBucket")) return true;
  const metadata = "$metadata" in error ? error.$metadata : undefined;
  return Boolean(metadata && typeof metadata === "object" &&
    "httpStatusCode" in metadata && metadata.httpStatusCode === 404);
}

export interface DeliveryRepositoryOptions {
  pointerKey?: string;
  fixedVersion?: string;
}

export class S3SnapshotRepositoryProvider {
  private readonly inflight = new Map<string, Promise<DeliverySnapshotAdapter>>();
  private cached?: { version: string; repository: DeliverySnapshotAdapter };
  private reads = 0;
  private latest?: { read: number; version: string };

  constructor(private readonly store: S3ObjectStore, private readonly options: DeliveryRepositoryOptions = {}) {}

  async getRepository() {
    const read = ++this.reads;
    const pointerKey = this.options.pointerKey ?? POINTER_KEY;
    const version = this.options.fixedVersion ??
      parsePointer(await this.store.getObject(pointerKey), pointerKey).version;
    if (!this.latest || read > this.latest.read) this.latest = { read, version };
    if (this.cached?.version === version) return this.cached;

    const key = manifestKey(version);
    let pending = this.inflight.get(key);
    if (!pending) {
      pending = DeliverySnapshotAdapter.load(this.store, version).finally(() => this.inflight.delete(key));
      this.inflight.set(key, pending);
    }
    const result = { version, repository: await pending };
    // A slower request must not displace a version observed by a later request.
    if (this.latest.version === version) this.cached = result;
    return result;
  }
}
