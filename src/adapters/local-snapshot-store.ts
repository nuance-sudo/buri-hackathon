import { readFile, realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { SnapshotIntegrityError, SnapshotUnavailableError } from "./snapshot-errors.js";
import type { S3ObjectStore } from "./delivery-repository.js";

export class FileSnapshotObjectStore implements S3ObjectStore {
  constructor(private readonly directory: string) {}

  async getObject(key: string): Promise<Uint8Array> {
    try {
      const root = await realpath(this.directory);
      const path = await realpath(resolve(root, key));
      const name = relative(root, path);
      if (isAbsolute(name) || name === ".." || name.startsWith(".." + sep)) {
        throw new SnapshotIntegrityError("Snapshot object is outside the delivery directory");
      }
      return await readFile(path);
    } catch (cause) {
      if (cause instanceof Error && "code" in cause && ["ENOENT", "ENOTDIR"].includes(String(cause.code))) {
        throw new SnapshotUnavailableError("Snapshot object is missing", { cause });
      }
      throw cause;
    }
  }
}
