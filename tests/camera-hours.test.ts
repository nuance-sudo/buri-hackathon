import { describe, expect, it } from "vitest";
import { firstObservationHour, readTime } from "../src/conversation/time.js";

const outside = { kind: "ask", question: expect.stringContaining("5時〜24時") };

describe("firstObservationHour", () => {
  it("switches to 5 on 2024-04-01 JST", () => {
    expect(firstObservationHour("2024-03-31")).toBe(0);
    expect(firstObservationHour("2024-04-01")).toBe(5);
    expect(firstObservationHour("2025-01-15")).toBe(5);
  });
});

describe("readTime with first=5", () => {
  it("all day starts at first", () => {
    expect(readTime("終日", 10, undefined, 5)).toEqual({ kind: "range", from: 5, to: 23 });
    expect(readTime("終日", 10)).toEqual({ kind: "range", from: 0, to: 23 });
  });
  it("explicit hours below first are asked again", () => {
    expect(readTime("4時", 10, undefined, 5)).toEqual(outside);
    expect(readTime("5時", 10, undefined, 5)).toEqual({ kind: "hour", hour: 5 });
    expect(readTime("4時", 10)).toEqual({ kind: "hour", hour: 4 });
  });
  it("relative hours below first are asked again", () => {
    expect(readTime("1時間前", 5, undefined, 5)).toEqual(outside);
    expect(readTime("1時間前", 6, undefined, 5)).toEqual({ kind: "hour", hour: 5 });
  });
  it("comparisons below first are asked again", () => {
    expect(readTime("4時と6時", 10, undefined, 5)).toEqual(outside);
    expect(readTime("5時と6時", 10, undefined, 5)).toEqual({ kind: "pair", slots: [5, 6] });
  });
  it("pending completion respects first", () => {
    expect(readTime("4時から", 10, undefined, 5)).toEqual(outside);
    expect(readTime("5時まで", 10, undefined, 5)).toEqual(outside);
    const pending = "6時から";
    expect(readTime("24時まで", 10, pending, 5)).toEqual({ kind: "range", from: 6, to: 23 });
  });
  it("allows 24:00 only as an end boundary", () => {
    expect(readTime("5時〜24時", 10, undefined, 5)).toEqual({ kind: "range", from: 5, to: 23 });
    expect(readTime("5時から24時まで", 10, undefined, 5)).toEqual({ kind: "range", from: 5, to: 23 });
    expect(readTime("5:00〜24:00", 10, undefined, 5)).toEqual({ kind: "range", from: 5, to: 23 });
    expect(readTime("24時", 10, undefined, 5)).toEqual(outside);
    expect(readTime("24時台", 10, undefined, 5)).toEqual(outside);
    expect(readTime("24時から", 10, undefined, 5)).toEqual(outside);
    expect(readTime("24時と6時", 10, undefined, 5)).toEqual(outside);
    expect(readTime("25時まで", 10, undefined, 5)).toEqual(outside);
  });
});
