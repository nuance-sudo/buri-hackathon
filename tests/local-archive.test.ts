import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { expect, it } from "vitest";
import { buildFixture, exportFabricSnapshot } from "../src/adapters/fixture-builder.js";
import { FABRIC_MANIFEST } from "../src/adapters/storage.js";
import { startLocalCli } from "../src/api/local-server.js";
import { digest, parquetFiles } from "../src/api/toyama-archive.js";

it("serves a verified local archive and its forecast under one version", async () => {
  const root = mkdtempSync(join(tmpdir(), "pulse-offline-"));
  try {
    const local = join(root, "local");
    const fabric = join(root, "fabric");
    await buildFixture(local);
    await exportFabricSnapshot(local, fabric, { parts: 1 });
    const manifest = readFileSync(join(fabric, FABRIC_MANIFEST));
    const files: Record<string, Uint8Array> = {
      [FABRIC_MANIFEST]: manifest,
      "events.json": Buffer.from('{"events":[],"venues":[]}'),
      "dates.json": Buffer.from('{"items":[]}'),
      "forecast.json": Buffer.from('{"days":[]}'),
    };
    for (const name of parquetFiles(JSON.parse(manifest.toString())).keys()) {
      files[name] = readFileSync(join(fabric, name));
    }
    const extensions = "data/fixtures/synthetic/lakehouse-extensions";
    for (const name of readdirSync(extensions).filter(name => name.endsWith(".json"))) {
      files[name] = readFileSync(join(extensions, name));
    }
    const bytes = zipSync(files, { level: 0 });
    const source = join(root, "preview.zip");
    writeFileSync(source, bytes);
    const args = ["--source", source, "--format", "archive", "--port", "0", "--sha256", digest(bytes)];
    const { server, origin } = await startLocalCli(args);
    try {
      expect(origin).toMatch(/^http:\/\/127\.0\.0\.1:/);
      for (const path of ["/locations", "/forecast", "/transit-network"]) {
        const result = await fetch(origin + path);
        expect(result.status, path).toBe(200);
        expect(result.headers.get("x-snapshot-version")).toBe("toyama-" + digest(bytes).slice(0, 16));
        const body = await result.json();
        if (path === "/forecast") expect(body).toEqual({ days: [] });
        if (path === "/locations") expect(body.items.length).toBeGreaterThan(0);
      }
    } finally {
      await new Promise<void>(resolve => server.close(() => resolve()));
    }
    writeFileSync(source, bytes.slice(1));
    await expect(startLocalCli(args)).rejects.toThrow("Invalid preview archive hash");
    files[FABRIC_MANIFEST] = Buffer.from(JSON.stringify({ ...JSON.parse(manifest.toString()), schema_version: "0.1" }));
    const incompatible = zipSync(files, { level: 0 });
    writeFileSync(source, incompatible);
    await expect(startLocalCli([...args.slice(0, -1), digest(incompatible)])).rejects.toThrow("data contract");
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}, 20_000);

it("rejects unpinned archives and mixing versions or files before opening the source", async () => {
  const base = ["--source", "missing.zip"];
  const archive = [...base, "--format", "archive"];
  const hash = ["--sha256", "0".repeat(64)];
  await expect(startLocalCli(archive)).rejects.toThrow("--sha256");
  await expect(startLocalCli([...base, ...hash])).rejects.toThrow("only valid with --format archive");
  for (const flag of ["--version", "--forecast-root", "--extensions", "--tram-network"]) {
    await expect(startLocalCli([...archive, ...hash, flag, "override"])).rejects.toThrow("cannot be used");
  }
});
