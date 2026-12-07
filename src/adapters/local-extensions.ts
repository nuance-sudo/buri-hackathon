import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { EXTENSION_NAMES, validateExtensionRows, validateParking } from "./extensions.js";
import type { ExtensionData } from "./extensions.js";
import { SnapshotIntegrityError } from "./snapshot-errors.js";

export interface ExtensionOptions {
  extensions?: string;
  "mesh-gold"?: string;
  "urban-gold"?: string;
  "parking-reference"?: string;
}

export const extensionArgs = {
  extensions: { type: "string" },
  "mesh-gold": { type: "string" },
  "urban-gold": { type: "string" },
  "parking-reference": { type: "string" },
} as const;

async function readJson(path: string, optional = false): Promise<unknown> {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (cause) {
    if (optional && cause instanceof Error && "code" in cause && cause.code === "ENOENT") return undefined;
    if (cause instanceof SyntaxError) throw new SnapshotIntegrityError(`Invalid extension JSON: ${path}`, { cause });
    throw cause;
  }
}

export async function loadLocalExtensions(options: ExtensionOptions): Promise<ExtensionData> {
  const tables: ExtensionData["tables"] = {};
  for (const name of EXTENSION_NAMES) {
    const specific = name === "gold_location_urban_structure" ? options["urban-gold"] : options["mesh-gold"];
    const directory = specific ?? options.extensions;
    if (!directory) continue;
    const value = await readJson(join(directory, `${name}.json`), !specific);
    if (value !== undefined) tables[name] = validateExtensionRows(name, value);
  }
  const parkingPath = options["parking-reference"] ?? (options.extensions && join(options.extensions, "parking-reference.json"));
  const reference = parkingPath ? await readJson(parkingPath, !options["parking-reference"]) : undefined;
  const parkingFacilities = reference === undefined ? undefined : validateParking(
    reference && typeof reference === "object" && "facilities" in reference ? reference.facilities : reference,
  );
  return { tables, parkingFacilities };
}
