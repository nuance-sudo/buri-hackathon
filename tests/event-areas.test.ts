import { expect, it } from "vitest";
import { eventAreas } from "../apps/web/src/pulse/event-areas.js";

it("covers Sanno across the month boundary and clears outside the scheduled dates", () => {
  for (const day of ["2026-05-31", "2026-06-01", "2026-06-02"]) {
    const [area] = eventAreas(day);
    expect(area.event.label).toBe("山王祭");
    expect(area.ring.at(-1)).toEqual(area.ring[0]);
    expect(Math.min(...area.ring.map(p => p[1]))).toBeLessThan(36.687294);
    expect(Math.max(...area.ring.map(p => p[1]))).toBeGreaterThan(36.689724);
  }
  for (const day of ["2026-05-30", "2026-06-03", "2026-05-25", undefined]) {
    expect(eventAreas(day)).toEqual([]);
  }
});

it.each([
  ["2026-05-16", "花と緑", 137.214615, 36.689072],
  ["2026-08-22", "BS富山", 137.21376, 36.708549],
  ["2026-10-03", "グルーヴ", 137.21228, 36.692028],
] as const)("uses a closed ring around the venue on %s", (date, label, x, y) => {
  const [{event, ring}] = eventAreas(date);
  expect(event.label).toBe(label);
  expect(ring[0]).toEqual(ring.at(-1));
  for (const [axis, center] of [x, y].entries()) {
    expect(Math.min(...ring.map(p => p[axis]))).toBeLessThan(center);
    expect(Math.max(...ring.map(p => p[axis]))).toBeGreaterThan(center);
  }
});
