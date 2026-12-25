import { afterEach, expect, it, vi } from "vitest";
// @ts-expect-error Node runs the administrative CLI directly as JavaScript.
import { main, readTestLog } from "../tools/conversation-eval/read-test-log.mjs";

const id = "012345abcdef";
const prefix = "test-log#" + id;
const table = "Test-Counter";
const args = [id, "--profile", "test"];
const number = (value: number) => ({ N: String(value) });
const key = (value: string) => ({ provider: { S: value } });
const now = 1_800_000_000_000;

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function fixture() {
  vi.spyOn(Date, "now").mockReturnValue(now);
  const expiresAt = number(now / 1000 + 90);
  const meta = { ...key(prefix), owner: { S: "private" }, count: number(2), startedAt: number(now - 500),
    closed: { BOOL: true }, expiresAt };
  const items = [{ kind: "question", question: "前日は？", owner: "private" }, { kind: "mark", target: 1 }]
    .map((payload, i) => ({ ...key(prefix + "#" + (i + 1)), expiresAt, owner: { S: "private" },
      recordedAt: number(now - 100 + i), payload: { S: JSON.stringify(payload) } })).reverse();
  const batch = { Responses: { [table]: items }, UnprocessedKeys: {} };
  const run = vi.fn((_command: string, params: string[], _options: { env: Record<string, string> }) => {
    const replies: Record<string, unknown> = {
      "describe-stacks": { Stacks: [{ Outputs: [{ OutputKey: "CounterTable", OutputValue: table }] }] },
      "get-item": { Item: meta },
      "batch-get-item": batch,
    };
    return JSON.stringify(replies[params[1]]);
  });
  return { run, meta, batch, items };
}

it("reads only the requested session and outputs ordered JSONL with the mark target", () => {
  const { run } = fixture();
  vi.stubEnv("AWS_ENDPOINT_URL", "https://example.invalid");
  vi.stubEnv("AWS_PROFILE", "other");
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  expect(main(args, run)).toBe(0);
  expect(output.mock.calls).toEqual([
    [JSON.stringify({ seq: 1, recordedAt: now - 100, payload: { kind: "question", question: "前日は？" } })],
    [JSON.stringify({ seq: 2, recordedAt: now - 99, payload: { kind: "mark", target: 1 } })],
  ]);
  expect(run).toHaveBeenCalledTimes(3);
  for (const [command, params, options] of run.mock.calls) {
    expect(command).toBe("aws");
    expect(params.slice(-7)).toEqual(["--profile", "test", "--region", "ap-northeast-1", "--no-cli-pager", "--output", "json"]);
    expect(Object.keys(options.env).filter(name => name.startsWith("AWS_"))).toEqual([]);
  }
  const [stack, meta, batch] = run.mock.calls.map(call => call[1]);
  expect(stack.slice(0, 4)).toEqual(["cloudformation", "describe-stacks", "--stack-name", "ToyamaPulseEventConversationWeb"]);
  expect(meta).toContain("--consistent-read");
  expect(JSON.parse(meta[meta.indexOf("--key") + 1])).toEqual(key(prefix));
  const request = JSON.parse(batch[batch.indexOf("--request-items") + 1]);
  expect(request[table]).toMatchObject({ ConsistentRead: true, Keys: [key(prefix + "#1"), key(prefix + "#2")] });
});

it("rejects invalid arguments before calling AWS and hides errors from the CLI", () => {
  const { run } = fixture();
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  const errors = vi.spyOn(console, "error").mockImplementation(() => {});
  for (const input of [[id], ["bad", "--profile", "test"], [...args, "--endpoint-url"], [id, "--profile", "--help"]])
    expect(main(input, run)).toBe(1);
  expect(run).not.toHaveBeenCalled();
  run.mockImplementationOnce(() => { throw new Error("private"); });
  expect(main(args, run)).toBe(1);
  expect(JSON.stringify(errors.mock.calls)).not.toContain("private");
  expect(output).not.toHaveBeenCalled();
});

it("does not request records for an expired or invalid session", () => {
  for (const expiresAt of [undefined, number(now / 1000), { N: "bad" }]) {
    const { run, meta } = fixture();
    Object.assign(meta, { expiresAt });
    expect(() => readTestLog(id, "test", run)).toThrow();
    expect(run).toHaveBeenCalledTimes(2);
  }
  const { run, meta } = fixture();
  meta.count = number(101);
  expect(() => readTestLog(id, "test", run)).toThrow();
  expect(run).toHaveBeenCalledTimes(2);
});

it("never prints a partial session when a record is missing, duplicated, expired or unprocessed", () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const missing = fixture();
  missing.items.pop();
  const duplicate = fixture();
  duplicate.items[1] = duplicate.items[0];
  const expired = fixture();
  expired.items[0].expiresAt = number(now / 1000);
  const unprocessed = fixture();
  unprocessed.batch.UnprocessedKeys = { [table]: { Keys: [key(prefix + "#2")] } };
  for (const { run } of [missing, duplicate, expired, unprocessed]) expect(main(args, run)).toBe(1);
  expect(output).not.toHaveBeenCalled();
});

const day = "2026-12-25";
const dayArgs = ["--day", day, "--profile", "test"];
const midnight = Date.parse(day + "T00:00:00+09:00");
const week = 7 * 86_400_000;
const entry = (id: string, startedAt: number) => ({ M: { id: { S: id }, startedAt: number(startedAt) } });

function daily(records: ReturnType<typeof entry>[] | undefined) {
  const { run } = fixture();
  vi.spyOn(Date, "now").mockReturnValue(midnight + week);
  run.mockImplementationOnce(() => JSON.stringify({ Stacks: [{ Outputs: [{ OutputKey: "CounterTable", OutputValue: table }] }] }));
  run.mockImplementationOnce(() => JSON.stringify(records ? {
    Item: { ...key("test-day#" + day), items: { L: records }, owner: { S: "private" } },
  } : {}));
  return run;
}

it("lists only unexpired sessions started on the requested JST date, without reading their content", () => {
  const next = "123456abcdef";
  const run = daily([entry(next, midnight + 60_000), entry("ffffffffffff", midnight), entry(id, midnight + 1)]);
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  expect(main(dayArgs, run)).toBe(0);
  expect(output.mock.calls).toEqual([
    [JSON.stringify({ id, startedAt: midnight + 1, startedJst: "2026-12-25T00:00:00.001+09:00" })],
    [JSON.stringify({ id: next, startedAt: midnight + 60_000, startedJst: "2026-12-25T00:01:00.000+09:00" })],
  ]);
  expect(run).toHaveBeenCalledTimes(2);
  const params = run.mock.calls[1][1];
  expect(params).toContain("--consistent-read");
  expect(JSON.parse(params[params.indexOf("--key") + 1])).toEqual(key("test-day#" + day));
});

it("handles missing, fully expired and future days without printing records", () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const run = daily(undefined);
  expect(main(dayArgs, run)).toBe(0);
  expect(run).toHaveBeenCalledTimes(2);
  for (const value of ["2026-12-24", "2027-01-02"]) {
    expect(main(["--day", value, "--profile", "test"], run)).toBe(0);
    expect(run).toHaveBeenCalledTimes(2);
  }
  expect(output).not.toHaveBeenCalled();
});

it("rejects impossible dates and malformed daily indexes without leaking partial rows", () => {
  const output = vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "error").mockImplementation(() => {});
  const run = daily([]);
  for (const value of ["2026-02-30", "2026-12-25T00:00:00", "2026-12-32"])
    expect(main(["--day", value, "--profile", "test"], run)).toBe(1);
  expect(run).not.toHaveBeenCalled();
  for (const invalid of [entry("bad", midnight + 2), entry(id, midnight - 1), entry(id, midnight + 86_400_000)])
    expect(main(dayArgs, daily([entry(id, midnight + 1), invalid]))).toBe(1);
  expect(main(dayArgs, daily(Array(101).fill(entry(id, midnight + 1))))).toBe(1);
  expect(output).not.toHaveBeenCalled();
});
