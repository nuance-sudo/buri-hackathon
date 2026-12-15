import { GetObjectCommand, ListObjectsV2Command, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { digest } from "../passages/receipts.js";
import type { BronzeStore } from "./collect.js";

export class AnalyticsStore implements BronzeStore {
  constructor(private bucket: string, private client: S3Client, private expectedBucketOwner?: string) {}

  async list(prefix: string) {
    const keys: string[] = [];
    let token: string | undefined;
    do {
      const page = await this.client.send(new ListObjectsV2Command({
        Bucket: this.bucket, Prefix: prefix, ContinuationToken: token, ExpectedBucketOwner: this.expectedBucketOwner,
      }));
      for (const { Key } of page.Contents ?? []) if (Key) keys.push(Key);
      token = page.NextContinuationToken;
    } while (token);
    return keys;
  }

  async getObject(key: string) {
    const response = await this.client.send(new GetObjectCommand({
      Bucket: this.bucket, Key: key, ExpectedBucketOwner: this.expectedBucketOwner,
    }));
    if (!response.Body) throw new Error(`Missing body: ${key}`);
    return response.Body.transformToByteArray();
  }

  async putImmutable(key: string, bytes: Uint8Array) {
    try {
      await this.client.send(new PutObjectCommand({
        Bucket: this.bucket, Key: key, Body: bytes, IfNoneMatch: "*", ExpectedBucketOwner: this.expectedBucketOwner,
      }));
    } catch (error) {
      if (!(error instanceof Error && error.name === "PreconditionFailed")) throw error;
      if (digest(await this.getObject(key)) !== digest(bytes)) throw new Error(`Version conflict: ${key}`);
    }
  }

  async replacePointer(key: string, bytes: Uint8Array, expectedETag: string | null) {
    await this.client.send(new PutObjectCommand({
      Bucket: this.bucket, Key: key, Body: bytes, ContentType: "application/json", ExpectedBucketOwner: this.expectedBucketOwner,
      ...(expectedETag === null ? { IfNoneMatch: "*" } : { IfMatch: expectedETag }),
    }));
  }
}
