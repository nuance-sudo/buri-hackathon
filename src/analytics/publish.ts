import { randomUUID } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { DeliverySnapshotAdapter, POINTER_KEY, digest, parsePointer } from "../adapters/delivery-repository.js";
import type { SnapshotPointer } from "../adapters/delivery-repository.js";
import type { AnalyticsStore } from "./store.js";

type Store = Pick<AnalyticsStore, "getObject" | "putImmutable" | "replacePointer">;

export async function activateVersion(store: Store, version: string, expectedETag: string | null) {
  if (!/^[a-z0-9][a-z0-9_]{0,47}$/.test(version)) throw new Error("Invalid analytics version");
  const key = `runs/${version}/pointer.json`;
  const { pointer, verifiedManifestSha256 } = JSON.parse(Buffer.from(await store.getObject(key)).toString("utf8"));
  const bytes = Buffer.from(JSON.stringify(pointer) + "\n");
  const archived = parsePointer(bytes, key);
  if (archived.version !== version || digest(await store.getObject(archived.manifestKey)) !== verifiedManifestSha256) {
    throw new Error("Archived pointer or verified manifest mismatch");
  }
  await DeliverySnapshotAdapter.load(store, version);
  // An A → B → A rollback must not restore the ETag seen by an older writer.
  const current = Buffer.from(JSON.stringify({ ...archived, activationId: randomUUID() }) + "\n");
  await store.replacePointer(POINTER_KEY, current, expectedETag);
}

export async function publishBundle(store: Store, bundle: string, verifiedManifestSha256: string, expectedETag: string | null) {
  const directory = resolve(bundle, "objects");
  const pointer = parsePointer(readFileSync(join(directory, POINTER_KEY)), POINTER_KEY);
  if (digest(readFileSync(join(directory, pointer.manifestKey))) !== verifiedManifestSha256) {
    throw new Error("Manifest differs from the Athena comparison");
  }
  for (const entry of readdirSync(directory, { withFileTypes: true, recursive: true })) {
    if (!entry.isFile()) continue;
    const file = join(entry.parentPath, entry.name);
    const key = relative(directory, file);
    if (key !== POINTER_KEY) await store.putImmutable(key, readFileSync(file));
  }
  await publishUploaded(store, pointer, verifiedManifestSha256, expectedETag);
}

export async function publishUploaded(store: Store, pointer: SnapshotPointer, verifiedManifestSha256: string, expectedETag: string | null) {
  const { version } = pointer;
  await store.putImmutable(`runs/${version}/pointer.json`, Buffer.from(JSON.stringify({ pointer, verifiedManifestSha256 })));
  await activateVersion(store, version, expectedETag);
}
