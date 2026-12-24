import { expect, it } from "vitest";
import { readTime } from "../src/conversation/time.js";
import { activeTerms, timePatch } from "../apps/web/src/conversation/edits.js";
import { groundedCandidates } from "../apps/web/src/conversation/candidates.js";
import { applyConditions } from "../src/conversation/conditions.js";
import { turn } from "../src/conversation/contract.js";
// @ts-expect-error The synthetic fixture is JS.
import { fixture } from "../tools/conversation-eval/replay.mjs";
// @ts-expect-error The map interpreter is JS.
import { createConversation } from "../apps/web/src/conversation/conversation.js";

const base = { places: ["09"], date: "2026-06-13", view: "when", hour: 16, from: 14, to: 18,
  age: 3, metric: "sum", forecast: false, area: null, all: false, zoom: 0 };

it("validates a cleared window without moving the cursor or clearing a protected field", () => {
  const text = "年代は解除しないで、時間帯だけ外して";
  const candidate = { ...base, ...timePatch(readTime(text, 16, undefined, 5), text, 16, 5) };
  const input = turn.parse({ version: 2, phase: "submit", text, history: [], need: "direct", base, candidate });
  input.conditions = groundedCandidates(input);
  expect(input.conditions).toEqual([{ field: "time", op: "CLEAR", candidates: [] }]);
  const changes = [{ field: "time" as const, op: "CLEAR" as const }];
  expect(applyConditions(input, changes)).toMatchObject({ hour: 16, from: 5, to: 23, age: 3 });
  input.candidate.hour = 5;
  expect(applyConditions(input, changes)).toBeUndefined();
});

it("keeps offsets and unrelated operands across a repair", () => {
  const text = "男性、6月2日の9時。訂正、六月三日の午前十時";
  const q = activeTerms(text);
  expect(q.indexOf("六月")).toBe(text.indexOf("六月"));
  expect(q).toContain("男性");
  expect(q).not.toContain("6月2日");
  expect(readTime(text, 16)).toEqual({ kind: "hour", hour: 10 });
});

it.each(["18時か20時で迷っています", "23時から1時間進める", "その次の1時間"])(
  "asks instead of comparing undecided clocks or crossing midnight: %s", text => {
    expect(readTime(text, 23, undefined, 5).kind).toBe("ask");
  });
it("separates a pair, a relative shift and a correction", () => {
  expect(readTime("午前9時と午後2時を比較", 8)).toEqual({ kind: "pair", slots: [9, 14] });
  expect(readTime("午後2時から2時間進めて", 8)).toEqual({ kind: "hour", hour: 16 });
  expect(readTime("午後2時、ではなく午前9時にして", 8)).toEqual({ kind: "hour", hour: 9 });
});

it("switches from an area to one camera and still allows explicit rankings", async () => {
  const data = fixture();
  const app = createConversation(data, [data.sites[8], data.sites[16]], []);
  const state = { ...base, places: [data.sites[8]], areaIds: ["1"], all: true, view: "compare" };
  const signal = new AbortController().signal;
  const moved = await app.route("場所はマリエではなく地下道南口に変更", state, signal);
  expect(moved.task.places.map((p: { locationId: string }) => p.locationId)).toEqual(["08"]);
  expect(moved.task.areaIds).toBeUndefined();
  expect(moved.task).toMatchObject({ hour: 16, age: 3, from: 14, to: 18 });
  expect((await app.route("富山駅周辺の上位ランキング", state, signal)).task.view).toBe("rank");
});

it("keeps an active age filter when the whole district is requested", async () => {
  const data = fixture();
  const app = createConversation(data, [data.sites[8], data.sites[16]], []);
  const state = { ...base, places: [data.sites[8]] };
  const req = await app.route("駅周辺全体の人流", state, new AbortController().signal);
  expect(req.task).toMatchObject({ areaIds: ["1"], age: 3 });
});
