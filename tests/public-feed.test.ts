import { expect, it } from "vitest";
import { toPublicFeed } from "../src/events/public-feed.js";

const item = {
  name: "広場の催し", venue: "グランドプラザ", date: "2027-01-09",
  event_status: "scheduled", source_url: "https://example.org/events/1",
  start_at: null, conditions: { admission: "free", audience: "internal" },
  observations: [{ metric: "internal" }],
};
const receipt = {
  version: 2, run_id: "private-run", discovered_by: "grok-web",
  status: "success", items: [item],
};

it("merges duplicate events and publishes only the map fields and source links", () => {
  const second = { ...receipt, items: [{ ...item, source_url: "https://example.org/events/2" }] };
  const body = toPublicFeed([receipt, second]);
  const feed = JSON.parse(body);
  expect(feed.version).toBe(1);
  expect(feed.rows).toHaveLength(1);
  expect(feed.rows[0].item).toEqual({
    name: item.name, venue: item.venue, date: item.date, conditions: { admission: "free" },
  });
  expect(feed.rows[0].sources).toEqual([item.source_url, second.items[0].source_url]);
  expect(feed.rows[0].rings).toHaveLength(1);
  expect(body).not.toMatch(/internal|private-run|observations|event_status/);
});

it("rejects a mixed batch if any file is invalid or belongs to a test run", () => {
  for (const bad of [{ version: 1 }, { run_id: "test-run" }, { discovered_by: "unknown" },
    { status: "failed" }, { items: [{}] }]) {
    expect(() => toPublicFeed([receipt, { ...receipt, ...bad }])).toThrow();
  }
});

it("rejects invalid dates, nested values and unsafe URLs before publication", () => {
  for (const bad of [
    { start_at: "2027-01-09T15:00:00Z" },
    { end_date: "2027-01-10", end_at: "2027-01-09T14:59:59Z" },
    { date: "2027-02-30" }, { end_date: "2027-01-08" }, { category: { private: true } },
    { conditions: { admission: "internal" } }, { venues: [{ name: {} }] },
    { source_url: "javascript:alert(1)" }, { source_url: "https://user:secret@example.org/" },
  ]) {
    expect(() => toPublicFeed([{ ...receipt, items: [{ ...item, ...bad }] }])).toThrow();
  }
});

it("rejects empty output, including events with no mapped venue", () => {
  expect(() => toPublicFeed([])).toThrow();
  expect(() => toPublicFeed([{ ...receipt, items: [{ ...item, venue: "不明" }] }])).toThrow();
});
