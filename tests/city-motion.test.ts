import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { locate, pedestrians, schedule, service, track, vehicles, walker } from "../apps/web/src/pulse/motion.js";
import type { MotionData } from "../apps/web/src/pulse/motion.js";

const data: MotionData = JSON.parse(readFileSync("data/map-lab/motion.json", "utf8"));
describe("3D city simulation", () => {
  it("honours service changes, holidays, feed identity and validity boundaries", () => {
    expect(service(data, "2026-05-01", data.uid)).toBe("平日");
    expect(service(data, "2026-05-04", data.uid)).toBe("土日祝");
    expect(service(data, "2026-05-09", data.uid)).toBe("土日祝");
    expect(service(data, "2026-05-01", "e1621ea0")).toBeNull();
    expect(service(data, "2027-03-14", data.uid)).toBeNull();
    expect(service(data, "2026-03-13", data.uid)).toBeNull();
    expect(schedule(data, null, 10)).toHaveLength(0);
  });
  it("follows corners by distance and clamps endpoints", () => {
    const path = track([[0, 0], [1, 0], [1, 1]]);
    expect(locate(path, -1)).toEqual([0, 0]);
    expect(locate(path, 89300 + 55500)).toEqual([1, 0.5]);
    expect(locate(path, Infinity)).toEqual([1, 1]);
  });
  it("keeps ordered calls through loops, hour boundaries and equal timestamps", () => {
    expect(data.runs).toHaveLength(723);
    expect(Object.keys(data.patterns)).toHaveLength(17);
    for (const [points, stops] of Object.values(data.patterns)) {
      expect(stops.every((s, i) => s < points.length && (!i || s > stops[i-1]))).toBe(true);
    }
    const runs = schedule(data, "平日", 7);
    const tie = runs.find(r => r.times.some((t,i) => t === r.times[i-1]))!;
    expect(vehicles([tie], 7 * 3600 + 35 * 60)[0].position.every(Number.isFinite)).toBe(true);
    expect(vehicles(runs, 7 * 3600)).toEqual(vehicles(schedule(data,"平日",6).filter(r => r.times[0] < 7 * 3600), 7 * 3600)
      .concat(vehicles(runs.filter(r => r.times[0] === 7 * 3600), 7 * 3600)));
    expect(vehicles([tie], tie.times.at(-1)!)).toEqual([]);
  });
  it("samples one selected attribute distribution including unclassified passages without changing volume", () => {
    const samples = ["01", "02"].map(locationId => ({ site: { locationId }, value: 200 }));
    const base = pedestrians(data, samples);
    const colored = pedestrians(data, samples, { locationId: "01", counts: [50, 100], colors: ["a", "b"] });
    expect(colored.map(person => person.color)).toEqual(["a", "b", "b", "#9daeb6", ...Array(4).fill("#849ca5")]);
    expect(colored.map(person => walker(person, 2))).toEqual(base.map(person => walker(person, 2)));
  });
  it("links symbols to positive volumes only, with bounded deterministic movement", () => {
    const make = (value: number | null) => pedestrians(data, [{site:{locationId:"01"}, value}]);
    expect(Object.keys(data.paths)).toHaveLength(27);
    expect(Object.values(data.paths).every(paths => paths.length === 4)).toBe(true);
    for (const v of [null, NaN, -1, 0]) expect(make(v)).toEqual([]);
    expect(make(51)).toHaveLength(2);
    expect(make(1e6)).toHaveLength(32);
    const person = make(30)[0];
    expect(walker(person, 0)).not.toEqual(walker(person, 1));
    expect(walker(person, 1)).toEqual(walker(make(30)[0], 1));
  });
});
