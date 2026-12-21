import { describe, expect, it, vi } from "vitest";
import type { Location } from "../src/contracts/models.js";
import { acceptsReply, initialSelection, selectDay, selectHour, selectSite, type SharedSelection }
  from "../apps/web/src/conversation/selection-state.js";
import { shareRead } from "../apps/web/src/conversation/shared-read.js";

const sites = ["09", "17", "20"].map(locationId => ({ locationId } as Location));
const latest = "2026-06-13";
const home = () => initialSelection(sites, latest, "snapshot-a");
const windowPlan = (): SharedSelection => ({
  ...home(), view: "event", baseline: "week", date: "2026-06-06",
  from: 12, to: 14, metric: "sum", hour: 13, age: 3,
});

describe("committed map and conversation selection (#127)", () => {
  it.each(["sum", "mean"] as const)("changing only the location retains the %s, interval, date, source, age and comparison", metric => {
    const base = { ...windowPlan(), metric };
    const changed = selectSite(base, sites[0]);
    expect(changed).toEqual({ ...base, places: [sites[0]] });
    expect(base.places.map(p => p.locationId)).toEqual(["17", "20"]);
    expect(selectSite(changed, sites[0])).toBe(changed);
    const nextDay = selectDay(changed, latest, false, true);
    expect(nextDay).toEqual({ ...changed, date: latest });
  });

  it("switching from area to site drops only the area and selecting an hour overrides the aggregate", () => {
    const scope: SharedSelection = { ...windowPlan(), areaIds: ["2"], area: "2", all: true, baseline: undefined };
    const changed = selectSite(scope, sites[1]);
    expect(changed).toMatchObject({ places: [sites[1]], area: null, all: false, metric: "sum", age: 3 });
    expect(changed.areaIds).toBeUndefined();
    const at = selectHour(changed, 17);
    expect(at).toMatchObject({ places: [sites[1]], age: 3, metric: "hour", hour: 17, date: "2026-06-06" });
    expect(selectHour(at, 17)).toBe(at);
    expect(() => selectHour(at, 24)).toThrow();
    expect(() => selectHour(at, 4)).toThrow();
  });

  it("a timeline selection clears a two-hour comparison, including when its first hour is tapped", () => {
    const base: SharedSelection = { ...home(), view: "chart", baseline: "pair", slots: [12, 14], hour: 12 };
    const selected = selectHour(base, 12);
    expect(selected).toMatchObject({ hour: 12, metric: "hour" });
    expect(selected.baseline).toBeUndefined();
    expect(selected.slots).toBeUndefined();
    expect(base.slots).toEqual([12, 14]);
  });

  it("can still compare two hours on a forecast day", () => {
    const base: SharedSelection = { ...home(), view: "chart", baseline: "pair", slots: [12, 14], hour: 12, age: 3 };
    const forecast = selectDay(base, "2026-06-14", true, false);
    expect(forecast).toMatchObject({ forecast: true, age: null, baseline: "pair", slots: [12, 14], hour: 12 });
    expect(selectDay(forecast, latest, false, true)).toMatchObject({ age: null, baseline: "pair", slots: [12, 14] });
  });

  it("a forecast drops unsupported attributes without resetting the selected interval or restoring them on return", () => {
    const base = windowPlan();
    const forecast = selectDay(base, latest, true, false);
    expect(forecast).toMatchObject({ date: latest, age: null, forecast: true, from: 12, to: 14, metric: "sum", hour: 13 });
    expect(forecast.baseline).toBeUndefined();
    expect(selectDay(forecast, latest, false, true).age).toBeNull();
    expect(selectDay(base, latest, false, false).age).toBeNull();
  });

  it("clear restores all startup fields, including location, date, clock, aggregation, comparison and age", () => {
    const before = selectSite(windowPlan(), sites[0]);
    const reset = initialSelection(sites, latest, before.version, before.revision + 1);
    expect(reset).toEqual({
      view: "home", version: "snapshot-a", revision: 1, date: latest, forecast: false, age: null,
      hour: 11, from: 5, to: 23, metric: "hour", places: [sites[1], sites[2]], all: false, zoom: 0, area: null,
    });
    expect(before.age).toBe(3);
  });

  it("checks request order, selected revision, snapshot version and cancellation separately", () => {
    const base = home();
    const { version, revision } = base;
    const controller = new AbortController();
    const request = { version, revision, id: 5, signal: controller.signal };
    expect(acceptsReply(base, 5, request)).toBe(true);
    expect(acceptsReply(base, 6, request)).toBe(false);
    expect(acceptsReply({ version, revision: revision + 1 }, 5, request)).toBe(false);
    expect(acceptsReply({ version: "snapshot-b", revision }, 5, request)).toBe(false);
    controller.abort();
    expect(acceptsReply(base, 5, request)).toBe(false);
  });
});

describe("in-flight reads in one snapshot", () => {
  function deferred() {
    let release!: (value: string) => void;
    const result = new Promise<string>(resolve => { release = resolve; });
    return { result, release };
  }
  it("shares a date across readers and aborts only the caller that left", async () => {
    const { result, release } = deferred();
    const loader = vi.fn((_key: string, _signal: AbortSignal) => result);
    const read = shareRead(loader);
    const first = new AbortController();
    const a = read(latest, first.signal);
    const b = read(latest, new AbortController().signal);
    first.abort();
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    expect(loader).toHaveBeenCalledOnce();
    expect(loader.mock.calls[0][1].aborted).toBe(false);
    release("ok");
    await expect(b).resolves.toBe("ok");
  });
  it("aborts the last consumer's request and prevents a late response from deleting the retry", async () => {
    const stale = deferred(), current = deferred();
    const loader = vi.fn((_key: string, _signal: AbortSignal) => current.result)
      .mockImplementationOnce(() => stale.result);
    const read = shareRead(loader);
    const first = new AbortController();
    const a = read(latest, first.signal);
    first.abort();
    expect(loader.mock.calls[0][1].aborted).toBe(true);
    const next = read(latest, new AbortController().signal);
    stale.release("late");
    await expect(a).rejects.toMatchObject({ name: "AbortError" });
    const shared = read(latest, new AbortController().signal);
    current.release("latest");
    await expect(Promise.all([next, shared])).resolves.toEqual(["latest", "latest"]);
    expect(loader).toHaveBeenCalledTimes(2);
  });
  it("never shares different dates or a rejected response", async () => {
    const loader = vi.fn(async (key: string) => key).mockRejectedValueOnce(Error("mismatch"));
    const read = shareRead(loader);
    const signal = new AbortController().signal;
    await expect(read(latest, signal)).rejects.toThrow("mismatch");
    await expect(Promise.all([read(latest, signal), read("2026-06-06", signal)])).resolves.toEqual([latest, "2026-06-06"]);
    await expect(read(latest, AbortSignal.abort())).rejects.toMatchObject({ name: "AbortError" });
    expect(loader).toHaveBeenCalledTimes(3);
  });
});
