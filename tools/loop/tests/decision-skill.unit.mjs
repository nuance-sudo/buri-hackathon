import { expect, test } from "vitest";
import { matches } from "../../../.agents/skills/toyama-decision-test/scripts/check.mjs";
import { readings } from "../../../.agents/skills/toyama-decision-test/scripts/readings.mjs";

test("a smaller count or a reversed delta cannot pass by substring", () => {
  expect(matches("通過数は15,956件", "5,956件")).toBe(false);
  expect(matches("-20件", "20件")).toBe(false);
  expect(matches("目安は16個", "6個")).toBe(false);
  expect(matches("通過数は5,956件", "5,956件")).toBe(true);
  expect(matches("差\t+1,616件", "+1,616件")).toBe(true);
});

function send(data, path, body, version = "synthetic") {
  data.capture({
    url: () => "https://example.invalid/" + path,
    request: () => ({ method: () => "GET" }),
    ok: () => true,
    headers: () => ({ "x-snapshot-version": version }),
    json: async () => body,
  });
}

test("team checks round each hourly forecast, include a measured zero and reject a changed snapshot", async () => {
  const data = readings();
  send(data, "locations?locationType=camera", { items: [{ locationId: "01", areaId: "1" }] });
  send(data, "forecast", { days: [{ day: "2026-12-19", sites: [
    { locationId: "01", predictions: { latest: Array(24).fill(1.6) } },
  ] }] });
  const items = Array.from({ length: 19 }, (_, i) => ({
    locationId: "01", observedDateJst: "2026-12-19", hourJst: i + 5, qualityFlag: "ok", passingCount: i ? 3 : 0,
  }));
  send(data, "pedestrian-counts", { items: items.slice(1) });
  await expect(data.expected("forecast", 0)).rejects.toThrow();
  send(data, "pedestrian-counts", { items });
  expect(await data.expected("forecast", 0)).toEqual(["38件", "54件", "+16件"]);
  send(data, "pedestrian-counts", { items }, "changed");
  await expect(data.expected("forecast", 0)).rejects.toThrow();
});
