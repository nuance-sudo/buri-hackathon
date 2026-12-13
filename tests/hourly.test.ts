import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { hourlyRows } from "../src/passages/hourly.js";

const header = "location_id,observed_at_jst,fetched_at_jst,passing_count";
const cameras = [
  { location_id: "19", supports_attributes: true },
  { location_id: "07", supports_attributes: false },
];
const cutoff = "2026-12-13T12:15:00.000001+09:00";
const hour = "2026-12-13T10:00:00+09:00";
const firstFetch = "2026-12-13T11:00:00+09:00";

describe("hourly camera CSV", () => {
  let dir: string;
  let path: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), "toyama-hourly-"));
    path = join(dir, "hourly.csv");
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  function write(...rows: string[]): void {
    writeFileSync(path, "\uFEFF" + [header, ...rows].join("\r\n") + "\r\n");
  }

  it("selects the latest version at cutoff, distinguishes zero and missing, and orders slots", () => {
    write(
      `19,${hour},${cutoff},`,
      `07,2026-12-13T02:00:00Z,2026-12-13T03:00:00Z,4`,
      `19,${hour},2026-12-13T12:15:00.000002+09:00,99`,
      `19,${hour},${firstFetch},5`,
      `07,${hour},${firstFetch},0`,
      `07,${hour},2026-12-13T02:00:00Z,0`,
      `07,2026-12-12T23:00:00+09:00,2026-12-13T00:00:00+09:00,5`,
    );
    expect(hourlyRows(path, cameras, "2026-12-13T03:15:00.000001Z")).toEqual([
      { location_id: "07", observed_at_jst: "2026-12-13T10:00:00.000000+09:00",
        fetched_at_jst: "2026-12-13T11:00:00.000000+09:00", passing_count: 0 },
      { location_id: "07", observed_at_jst: "2026-12-13T11:00:00.000000+09:00",
        fetched_at_jst: "2026-12-13T12:00:00.000000+09:00", passing_count: 4 },
      { location_id: "19", observed_at_jst: "2026-12-13T10:00:00.000000+09:00",
        fetched_at_jst: cutoff, passing_count: null },
    ]);
  });

  it("selects the target date in JST across the UTC date boundary", () => {
    write(
      "07,2026-12-12T15:00:00Z,2026-12-12T16:00:00Z,1",
      "07,2026-12-12T14:00:00Z,2026-12-12T15:00:00Z,2",
    );
    const rows = hourlyRows(path, cameras, "2026-12-12T16:00:00Z");
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ observed_at_jst: "2026-12-13T00:00:00.000000+09:00", passing_count: 1 });
  });

  it("returns no rows when the file contains just a header or all rows arrived after cutoff", () => {
    write();
    expect(hourlyRows(path, cameras, cutoff)).toEqual([]);
    write(`07,${hour},2026-12-13T12:15:00.000002+09:00,1`);
    expect(hourlyRows(path, cameras, cutoff)).toEqual([]);
  });

  it("rejects conflicting records at the same fetch instant even after a newer correction", () => {
    write(
      `07,${hour},${cutoff},3`,
      `07,${hour},${firstFetch},`,
      `07,${hour},2026-12-13T02:00:00Z,2`,
    );
    expect(() => hourlyRows(path, cameras, cutoff)).toThrow("Conflicting counts");
  });

  it.each([
    ["unknown camera", `01,${hour},${firstFetch},1`, "Unknown location"],
    ["missing field", `07,${hour},${firstFetch}`, "Invalid field count"],
    ["minute offset", "07,2026-12-13T10:01:00+09:00,2026-12-13T11:01:00+09:00,1", "JST hour start"],
    ["fractional hour start", "07,2026-12-13T10:00:00.000001+09:00,2026-12-13T11:01:00+09:00,1", "JST hour start"],
    ["incomplete hour", `07,${hour},2026-12-13T10:59:59.999999+09:00,1`, "before the hour ended"],
    ["missing timezone", `07,${hour},2026-12-13T11:00:00,1`, "Expected an ISO timestamp"],
    ["invalid date", `07,${hour},2026-11-31T11:00:00+09:00,1`, "Expected an ISO timestamp"],
    ["negative count", `07,${hour},${firstFetch},-1`, "Invalid passing_count"],
    ["fractional count", `07,${hour},${firstFetch},0.5`, "Invalid passing_count"],
    ["unsafe integer", `07,${hour},${firstFetch},9007199254740992`, "Invalid passing_count"],
  ])("rejects %s", (_, row, error) => {
    write(row);
    expect(() => hourlyRows(path, cameras, cutoff)).toThrow(error);
  });

  it("requires the exact column order", () => {
    writeFileSync(path, "location_id,fetched_at_jst,observed_at_jst,passing_count\n");
    expect(() => hourlyRows(path, cameras, cutoff)).toThrow("Expected hourly CSV columns");
  });

  it("rejects invalid UTF-8", () => {
    writeFileSync(path, Buffer.concat([Buffer.from(header + "\n"), Buffer.from([0x80])]));
    expect(() => hourlyRows(path, cameras, cutoff)).toThrow();
  });
});
