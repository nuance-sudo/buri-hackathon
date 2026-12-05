import { expect, test } from "vitest";
import { formatCount } from "../ui/display.mjs";

test("keeps missing, zero and positive values distinct", () => {
  expect([null, 0, 42].map(formatCount)).toEqual(["未計測", "0", "42"]);
});
