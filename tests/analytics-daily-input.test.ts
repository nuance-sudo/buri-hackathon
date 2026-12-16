import { prepareSources, scheduledDay } from "../src/analytics/daily.js";
import { digest } from "../src/passages/receipts.js";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { zipSync } from "fflate";
import { afterEach, describe, expect, it } from "vitest";
import { checkDailyCoverage, dailyRange, extractLedger } from "../src/analytics/daily-input.js";
import type { loadRealInput } from "../src/analytics/real-input.js";

type Report = ReturnType<typeof loadRealInput>["report"];
const text = (value: string) => new TextEncoder().encode(value);
const hash = "a".repeat(64);
const receipt = (id = "01", date = "2025-01-02") =>
  `bronze/receipts/${date}/${id}/2025-01-03T01-00-00.000000+09-00-${hash}.json`;
const dirs: string[] = [];
const temp = () => { const dir = mkdtempSync(join(tmpdir(), "daily-input-")); dirs.push(dir); return dir; };
afterEach(() => { for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("dailyRange", () => {
  it("uses JST yesterday and 11 inclusive days", () => {
    expect(dailyRange(new Date("2025-03-10T00:00:00+09:00"))).toEqual({ from: "2025-02-27", to: "2025-03-09" });
  });
  it("handles the JST boundary", () => {
    expect(dailyRange(new Date("2025-03-10T14:59:59Z")).to).toBe("2025-03-09");
    expect(dailyRange(new Date("2025-03-10T15:00:00Z")).to).toBe("2025-03-10");
  });
  it("crosses year boundaries", () => {
    expect(dailyRange(new Date("2025-12-31T15:00:00Z"))).toEqual({ from: "2025-12-21", to: "2025-12-31" });
    expect(dailyRange(new Date("2026-01-05T00:00:00Z"))).toEqual({ from: "2025-12-25", to: "2026-01-04" });
  });
});

describe("extractLedger", () => {
  it("extracts ledger files only", () => {
    const dir = temp();
    extractLedger(zipSync({ [receipt()]: text("{}"), [`bronze/originals/${hash}.csv`]: text("x"),
      "annual/2024.csv": text("no"), "day-ahead/a.json": text("no") }), dir);
    expect(readFileSync(join(dir, receipt()), "utf8")).toBe("{}");
    expect(existsSync(join(dir, `bronze/originals/${hash}.csv`))).toBe(true);
    expect(existsSync(join(dir, "annual"))).toBe(false);
    expect(existsSync(join(dir, "day-ahead"))).toBe(false);
  });
  it("rejects traversal and invalid paths", () => {
    for (const name of ["bronze/receipts/../../x.json", "../x", "/abs/x", "bronze\\receipts\\x",
      "bronze/receipts/2025-01-02/28/x.json", "bronze/receipts/2025-13-02/01/2025-01-03T01-00-00.000000+09-00-" + hash + ".json",
      "bronze/originals/short.csv", "bronze/receipts/2025-01-02/01/x.json"]) {
      expect(() => extractLedger(zipSync({ [name]: text("x") }), temp()), name).toThrow();
    }
  });
  it("rejects empty or irrelevant-only archives", () => {
    expect(() => extractLedger(new Uint8Array(), temp())).toThrow();
    expect(() => extractLedger(zipSync({ "annual/a.csv": text("x") }), temp())).toThrow();
  });
  it("rejects overwrite", () => {
    const dir = temp();
    const bytes = zipSync({ [receipt()]: text("{}") });
    extractLedger(bytes, dir);
    expect(() => extractLedger(bytes, dir)).toThrow(/overwrite/);
  });
  it("rejects archives above 128 MiB", () => {
    const bytes = zipSync({ [receipt()]: text("{}") });
    // Declare an oversized entry in the central directory without allocating it.
    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.length);
    const central = view.getUint32(bytes.length - 6, true);
    view.setUint32(central + 24, 129 * 1024 * 1024, true);
    expect(() => extractLedger(bytes, temp())).toThrow(/128 MiB/);
  });
});

const ids = Array.from({ length: 27 }, (_, i) => String(i + 1).padStart(2, "0"));
function report(override: (date: string, id: string) => string | null = () => "available"): Report {
  const selection = [];
  for (let d = 1; d <= 11; d++) for (const id of ids) {
    selection.push({ date: `2024-12-${String(d + 20).padStart(2, "0")}`, locationId: id, latestStatus: override(`2024-12-${d + 20}`, id) });
  }
  return { range: { from: "2024-12-21", to: "2024-12-31" }, cameraIds: ids, selection } as unknown as Report;
}

describe("checkDailyCoverage", () => {
  it("accepts completed acquisitions including 404 and missing_metric", () => {
    expect(() => checkDailyCoverage(report(() => "available"))).not.toThrow();
    expect(() => checkDailyCoverage(report((_d, id) => id === "02" ? "not_found" : id === "03" ? "missing_metric" : "available"))).not.toThrow();
  });
  it("rejects unacquired cells", () => {
    expect(() => checkDailyCoverage(report((d, id) => d === "2024-12-25" && id === "05" ? null : "available"))).toThrow(/Incomplete/);
  });
  it("rejects errors", () => {
    for (const status of ["http_error", "transport_error", "invalid_csv"]) {
      expect(() => checkDailyCoverage(report((_d, id) => id === "27" ? status : "available"))).toThrow(/Incomplete/);
    }
  });
  it("rejects when the previous day has no locations", () => {
    expect(() => checkDailyCoverage(report(() => "not_found"))).toThrow(/previous day/);
    expect(() => checkDailyCoverage(report(d => d === "2024-12-31" ? null : "available"))).toThrow(/previous day/);
  });
  it("rejects wrong range length or cameras", () => {
    const r = report();
    expect(() => checkDailyCoverage({ ...r, range: { from: "2024-12-22", to: "2024-12-31" } } as Report)).toThrow();
    expect(() => checkDailyCoverage({ ...r, cameraIds: ids.slice(1) } as Report)).toThrow();
  });
});


it("limits the final runs to the last collection day and rejects late, future or malformed events", () => {
  const now = new Date("2027-01-12T00:10:12Z");
  expect(scheduledDay(now, "2027-01-12T00:10:00Z")).toEqual({ from: "2026-12-30", to: "2027-01-09" });
  expect(dailyRange(new Date("2027-01-11T00:10:00Z")).to).toBe("2027-01-09");
  for (const event of ["2027-01-11T23:40:00Z", "2027-01-12T00:11:00Z", "invalid"]) {
    expect(() => scheduledDay(now, event)).toThrow(/schedule event/);
  }
});

it("allows a corrected observation but blocks loss of an already selected camera-day", () => {
  const previous = report();
  previous.selection[0].selectedHash = hash;
  const candidate = report();
  expect(() => checkDailyCoverage(candidate, previous)).toThrow(/Lost observation/);
  candidate.selection[0].selectedHash = "b".repeat(64);
  expect(() => checkDailyCoverage(candidate, previous)).not.toThrow();
});

it("pins both the source manifest and its originals and rejects unsafe local names", async () => {
  const bytes = text("test");
  const file = (path: string) => ({ path, sha256: digest(bytes) });
  const recipe = (path: string) => text(JSON.stringify({
    locations: file(path), calendar: file("calendar.json"), events: file("events.json"),
    transit: [{ file: file("feed.zip") }], weather: [{ file: file("station.csv") }],
  }));
  const load = (manifest: Uint8Array, original = bytes, sha = digest(manifest)) =>
    prepareSources(temp(), sha, async key => key.startsWith("daily-input/") ? manifest : original);
  await expect(load(recipe("locations.json"))).resolves.toHaveProperty("calendar.path", "calendar.json");
  await expect(load(recipe("../locations.json"))).rejects.toThrow(/source reference/);
  await expect(load(recipe("locations.json"), text("bad"))).rejects.toThrow(/source hash/);
  await expect(load(recipe("locations.json"), bytes, hash)).rejects.toThrow(/manifest hash/);
});
