import { describe, expect, it } from "vitest";
import { advance, defaultDuration, durations, timeText } from "../apps/web/src/pulse/clock.js";
import { schedule, vehicles, type MotionData } from "../apps/web/src/pulse/motion.js";

describe("PULSE shared clock", () => {
  it("plays a full day in 30 seconds by default", () => {
    expect(durations).toContain(defaultDuration);
    expect(advance(0, 1250, "playing", 0, defaultDuration)).toBe(3600);
    expect(advance(0, 15000, "playing", 0, defaultDuration)).toBe(43200);
    expect(advance(0, 30000, "playing", 0, defaultDuration)).toBe(0);
  });
  for (const first of [0, 5]) {
    for (const duration of durations) {
      it(`loops ${first}–23 in ${duration}s without losing the offset`, () => {
        const start = first * 3600 + 93;
        const mid = advance(start, duration * 500, "playing", first, duration);
        expect(mid).toBe(start + (24 - first) * 1800);
        expect(advance(mid, duration * 500, "playing", first, duration)).toBe(start);
      });
    }
  }
  it("keeps the exact timestamp when pausing and switching speed", () => {
    const t = advance(8 * 3600, 1250, "playing", 0, 60);
    expect(timeText(t)).toBe("08:30:00");
    expect(advance(t, 99999, "paused", 0, 180)).toBe(t);
    expect(timeText(advance(t, 250, "playing", 0, 180))).toBe("08:32:00");
  });
  it("loops fixed playback at 12x within one hour", () => {
    expect(timeText(advance(32394, 1000, "fixed", 5, 20))).toBe("08:00:06");
  });
  it("keeps a through tram moving across the hour", () => {
    const data: MotionData = { uid: "test", start: "", end: "", exceptions: {}, paths: {},
      patterns: { line: [[[137,36],[137.01,36]], [0,1]] }, runs: [["line","weekday",[32340,32460]]] };
    const before = 32388;
    const after = advance(before, 50, "playing", 0, 180);
    const x = (seconds: number) => vehicles(schedule(data, "weekday", Math.floor(seconds / 3600)), seconds)[0].position[0];
    expect(timeText(after)).toBe("09:00:12");
    expect(x(after) - x(before)).toBeCloseTo(0.01 * 24 / 120, 8);
  });
});
