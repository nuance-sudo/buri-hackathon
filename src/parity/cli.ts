import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { DuckDBParquetAdapter } from "../adapters/duckdb-local.js";
import { FabricLakehouseSnapshotAdapter } from "../adapters/fabric-snapshot.js";
import { writeJson } from "../adapters/storage.js";
import { SCHEMA, parityReport, verifyParity } from "./verifier.js";
import type { ParityReport } from "./verifier.js";

async function compareSnapshots(localPath: string, fabricPath: string): Promise<ParityReport> {
  let local: DuckDBParquetAdapter | undefined;
  let fabric: FabricLakehouseSnapshotAdapter | undefined;
  try {
    local = new DuckDBParquetAdapter(localPath);
    fabric = new FabricLakehouseSnapshotAdapter(fabricPath);
    const targetDates = new Set<string>();
    const eventIds = new Set<string>();
    for (const repository of [local, fabric]) {
      try {
        for (const date of repository.snapshotMetadata.generation.transit_target_dates) targetDates.add(date);
      } catch { /* The verifier reports malformed snapshot metadata. */ }
      for (const [table, field, into] of [
        ["fact_transit_stop_hourly", "service_date_jst", targetDates],
        ["dim_event", "event_id", eventIds],
      ] as const) {
        try {
          for (const row of await repository.readTable(table)) {
            const value = row[field];
            if (typeof value === "string") into.add(value);
          }
        } catch { /* The verifier reports unreadable tables. */ }
      }
    }
    return await verifyParity(local, fabric, { targetDates: [...targetDates].sort(), eventIds: [...eventIds].sort() });
  } catch (error) {
    return parityReport([{ category: SCHEMA, path: "snapshot", message: String(error), local: null, fabric: null }]);
  } finally {
    await Promise.all([local?.close(), fabric?.close()]);
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  try {
    const { values } = parseArgs({ options: {
      local: { type: "string" }, fabric: { type: "string" }, report: { type: "string" },
    } });
    if (!values.local || !values.fabric) throw new Error("Usage: parity --local <dir> --fabric <dir> [--report <path>]");
    const report = await compareSnapshots(values.local, values.fabric);
    console.log(JSON.stringify(report, null, 2));
    if (values.report) writeJson(values.report, report);
    process.exitCode = report.passed ? 0 : 1;
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
}
