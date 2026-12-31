import { expect, it } from "vitest";
import { cameraNames } from "../src/conversation/assist.js";
import type { Location } from "../src/contracts/models.js";
import { reduceFlow, total, type Flow } from "../apps/web/src/conversation/event-flow.js";

const sites = cameraNames.map((displayName, i) => ({
  displayName, locationId: String(i + 1).padStart(2, "0"),
} as Location));
const spring = { name: "山王まつり", dates: ["2026-05-31", "2026-06-01", "2026-06-02"] };
const autumn = { name: "富山まつり", dates: ["2026-09-26", "2026-09-27"] };
const exhibition = { name: "ガウディ展", dates: ["2026-06-13"] };
const observe = (day: string, id: string, hour: number, age: number | null) => {
  if (day === "2026-06-13" && id === "20" && hour === 14) return null;
  if (day === "2026-06-13" && id === "20" && hour === 15) return 0;
  if (day === "2026-05-31" && id === "20" && hour === 17) return 500;
  if (day === "2026-06-13" && ["17", "09"].includes(id) && hour >= 16 && hour <= 18) return 120;
  const count = Number(day.slice(-2)) + Number(id) + hour;
  return age === 2 ? Math.floor(count / 4) : count;
};

function conversation() {
  let state: Flow | undefined;
  return (text: string, expected: Partial<Flow>, event?: typeof spring) => {
    const next = reduceFlow(state, text, event, sites, observe);
    expect(next, text).toMatchObject(expected);
    state = next;
    return next!;
  };
}

const lunch = { from: 11, to: 13 };
const evening = { from: 16, to: 18 };
const all = { from: 5, to: 23 };
const first = { days: [spring.dates[0]] };
const week = { comparison: "week" as const, compare: "2026-05-24" };

it("keeps the location while the visitor picks one of the dates", () => {
  const turn = conversation();
  turn("山王まつりのとき、総曲輪フェリオってどのくらい人通った？",
    { kind: "ask", eventDays: spring.dates, days: [], places: ["17"] }, spring);
  turn("じゃあ初日だけ", { ...first, ...all, places: ["17"], kind: "show" });
  turn("夕方に絞ると？", { ...first, ...evening, places: ["17"] });
  turn("前の週の日曜より多かった？", { ...first, ...week, ...evening, places: ["17"] });
});

it("moves the previous week when the event date changes", () => {
  const turn = conversation();
  turn("6月1日の山王まつり、中央通りの昼の人通りを教えて",
    { days: [spring.dates[1]], ...lunch, places: ["20"] }, spring);
  turn("先週の同じ時間と比べて", { ...lunch, compare: "2026-05-25", places: ["20"] });
  turn("同じ比較を総曲輪フェリオでも", { ...lunch, compare: "2026-05-25", places: ["17"] });
  turn("やっぱり最終日で比べよう", { days: [spring.dates[2]], ...lunch, compare: "2026-05-26", places: ["17"] });
});

it("keeps the two locations and the earlier difference until a single location is requested", () => {
  const turn = conversation();
  turn("富山まつり初日の昼、マルート前の人通りは？", { ...lunch, places: ["09"] }, autumn);
  turn("地下道南口とどっちが多かった？", { ...lunch, places: ["09", "08"], compare: null });
  turn("夕方も同じ傾向？", { ...evening, places: ["09", "08"], previousDifference: 3 });
  turn("地下道南口だけでいいや", { ...evening, places: ["08"], previousDifference: null });
});

it("applies corrections to one field at a time", () => {
  const turn = conversation();
  turn("山王まつりの最終日、夕方の中央通りは？", { days: [spring.dates[2]], ...evening, places: ["20"] }, spring);
  turn("ごめん、中央通りじゃなくて総曲輪ベース", { days: [spring.dates[2]], ...evening, places: ["19"] });
  turn("やっぱり初日だった", { ...first, ...evening, places: ["19"] });
  turn("時間の指定だけ外して", { ...first, ...all, places: ["19"] });
});

it("compares both days with the same age filter and clears it independently", () => {
  const turn = conversation();
  const base = { days: [autumn.dates[1]], ...lunch, places: ["17"] };
  turn("富山まつり2日目の昼、総曲輪フェリオは何人通った？", { ...base, age: null }, autumn);
  turn("20代だけだと？", { ...base, age: 2 });
  const filtered = turn("そのまま前の週と比較して", { ...base, age: 2, compare: "2026-09-20" });
  expect(total(filtered, autumn.dates[1], "17", observe)).toBe(41);
  expect(total(filtered, "2026-09-20", "17", observe)).toBe(36);
  turn("年代は全部に戻して", { ...base, age: null, compare: "2026-09-20" });
});

it("uses the observed peak hour at the next location without finding a new peak", () => {
  const turn = conversation();
  turn("山王まつり初日、中央通りのピークは何時？", { ...first, ...all, kind: "peak", peak: 17 }, spring);
  turn("その時間の総曲輪フェリオは？", { ...first, places: ["17"], from: 17, to: 17 });
  turn("同じ時間、前週はどうだった？", { ...first, ...week, from: 17, to: 17 });
  turn("比較はそのまま、昼全体に広げて", { ...first, ...week, ...lunch });
});

it("transfers a relative comparison to a different event and then removes it", () => {
  const turn = conversation();
  turn("山王まつりの初日、総曲輪フェリオの夕方を見たい", { ...first, ...evening, places: ["17"] }, spring);
  turn("前週と比較して", { ...first, ...week, ...evening });
  const base = { event: autumn.name, days: [autumn.dates[0]], ...evening, places: ["17"] };
  turn("富山まつりの初日も同じ条件で比べて", { ...base, compare: "2026-09-19" }, autumn);
  turn("比較をやめて当日の分だけ見せて", { ...base, comparison: null, compare: null });
});

it("preserves both dates while explaining the limits of causal inference", () => {
  const turn = conversation();
  const base = { days: [spring.dates[1]], places: ["17"] };
  turn("山王まつりの6月1日、総曲輪フェリオの夕方は？", { ...base, ...evening }, spring);
  turn("前の週からどれくらい変わった？", { ...base, ...evening, compare: "2026-05-25" });
  turn("この差ってお祭りの影響かな？", { ...base, ...evening, compare: "2026-05-25", kind: "cause" });
  turn("じゃあ昼の差も見せて", { ...base, ...lunch, compare: "2026-05-25", kind: "show" });
});

it("resumes passage counts after questions about intent and unique people", () => {
  const turn = conversation();
  const base = { days: [autumn.dates[0]], ...evening, places: ["09"] };
  turn("富山まつり初日のマルート前、夕方の人通りは？", base, autumn);
  turn("そのうち祭りに来た人は何人？", { ...base, kind: "purpose" });
  turn("じゃあ重複を除いた人数は？", { ...base, kind: "unique" });
  turn("通過数でいいから前週と比べて", { ...base, compare: "2026-09-19", kind: "show" });
});

it("starts the event flow at the chosen location, after the venue lookup", () => {
  expect(reduceFlow(undefined, "グランドプラザのイベント", undefined, sites, observe)).toBeUndefined();
  const clicked = reduceFlow(undefined, "", exhibition, sites, observe, { date: exhibition.dates[0], id: "08", week: false });
  const base = { days: exhibition.dates, places: ["08"] };
  expect(clicked).toMatchObject({ ...base, ...all });
  const later = reduceFlow(clicked, "夕方だけにして", undefined, sites, observe);
  expect(later).toMatchObject({ ...base, ...evening });
  expect(reduceFlow(later, "前の週と比較して", undefined, sites, observe))
    .toMatchObject({ ...base, ...evening, compare: "2026-06-06" });
});

it("resolves standalone questions by date, location and comparison axis", () => {
  const single = (text: string, event: typeof spring) => reduceFlow(undefined, text, event, sites, observe)!;
  const eveningCount = single("ガウディ展の日、総曲輪フェリオの夕方は何人通った？", exhibition);
  expect(eveningCount).toMatchObject({ ...evening, days: exhibition.dates, places: ["17"] });
  expect(total(eveningCount, exhibition.dates[0], "17", observe)).toBe(360);
  expect(single("山王まつり初日の昼の中央通り、前の週と比べてどう？", spring))
    .toMatchObject({ ...first, ...lunch, ...week, places: ["20"] });
  expect(single("富山まつり初日の夕方、マルート前と地下道南口はどっちが多かった？", autumn))
    .toMatchObject({ ...evening, places: ["09", "08"], compare: null });
  expect(single("山王まつりの3日間、総曲輪フェリオの夕方を日別に見たい", spring))
    .toMatchObject({ ...evening, days: spring.dates, places: ["17"] });
  expect(single("富山まつりの初日と2日目、中央通りの昼はどっちが多かった？", autumn))
    .toMatchObject({ ...lunch, days: [autumn.dates[1]], compare: autumn.dates[0], comparison: "fixed" });
});

it("distinguishes a missing hour, a zero count and an unavailable comparison day", () => {
  const day = exhibition.dates[0];
  const missing = reduceFlow(undefined, "ガウディ展の日の中央通り、14時台ってどれくらい？", exhibition, sites, observe)!;
  const zero = reduceFlow(undefined, "ガウディ展の日の中央通り、15時台ってどれくらい？", exhibition, sites, observe)!;
  expect(total(missing, day, "20", observe)).toBeNull();
  expect(total(zero, day, "20", observe)).toBe(0);
  const q = "ガウディ展の日の夕方、マルート前は前週より多かった？";
  const unavailable = reduceFlow(undefined, q, exhibition, sites, d => d === day ? 120 : null)!;
  expect(unavailable).toMatchObject({ kind: "missingCompare", compare: "2026-06-06", ...evening });
  expect(total(unavailable, day, "09", observe)).toBe(360);
  expect(reduceFlow(undefined, q, exhibition, sites, observe)?.kind).toBe("show");
});

it("keeps explicit comparison dates fixed across years and does not mutate the previous turn", () => {
  const event = { name: "年越し", dates: ["2027-12-31", "2028-01-02"] };
  const current = reduceFlow(undefined, "年越し初日の中央通りの昼", event, sites, observe)!;
  const fixed = reduceFlow(current, "12月24日と比較して", undefined, sites, observe)!;
  expect(fixed).toMatchObject({ comparison: "fixed", compare: "2027-12-24" });
  expect(reduceFlow(fixed, "最終日に変更", undefined, sites, observe))
    .toMatchObject({ days: ["2028-01-02"], compare: "2027-12-24" });
  expect(reduceFlow(fixed, "前週と比較して", undefined, sites, observe)?.compare).toBe("2027-12-24");
  expect(current).toMatchObject({ compare: null, days: ["2027-12-31"] });
});

it("leaves unresolved requests to the existing panel and does not invent a peak", () => {
  const state = reduceFlow(undefined, "山王まつり初日の中央通りの昼", spring, sites, observe)!;
  for (const q of ["こんにちは", "総曲輪の夕方", "4日目", "夕方と昼", "20代と30代", "明日の予測",
    "前日の夕方", "翌日の昼", "マルート前と", "前週の土曜日と比べて", "先週の月曜は？"]) {
    expect(reduceFlow(state, q, undefined, sites, observe), q).toBeUndefined();
  }
  const peak = (read: () => number | null) =>
    reduceFlow(undefined, "山王まつり初日の中央通りのピーク", spring, sites, read)?.peak;
  expect(peak(() => 12)).toBeNull();
  expect(peak(() => null)).toBeNull();
});

it.each(["12月28日にして", "前日"])("keeps the clicked event and its relative week on %s", text => {
  const start = "2026-12-12";
  const clicked = reduceFlow(undefined, "", { name: "冬のリンク", dates: [start], end: "2027-01-11" },
    sites, observe, { date: "2026-12-29", id: "23", week: true });
  expect(clicked).toMatchObject({ event: "冬のリンク", days: ["2026-12-29"], compare: "2026-12-22" });
  expect(reduceFlow(clicked, text, undefined, sites, observe)).toMatchObject({
    event: "冬のリンク", days: ["2026-12-28"], compare: "2026-12-21", comparison: "week", places: ["23"],
  });
  expect(reduceFlow(clicked, "2027年1月2日にして", undefined, sites, observe))
    .toMatchObject({ days: ["2027-01-02"], compare: "2026-12-26" });
  expect(reduceFlow(clicked, "1月2日にして", undefined, sites, observe))
    .toMatchObject({ days: ["2027-01-02"], compare: "2026-12-26" });
  expect(reduceFlow(clicked, "最終日にして", undefined, sites, observe))
    .toMatchObject({ days: ["2027-01-11"], compare: "2027-01-04" });
  expect(reduceFlow(clicked, "12月11日にして", undefined, sites, observe)).toBeUndefined();
  expect(reduceFlow(clicked, "2027年1月12日にして", undefined, sites, observe)).toBeUndefined();
});

it("identifies a short schedule consistently across a card and a named follow-up", () => {
  const name = "春の広場";
  const dates = ["2026-05-31","2026-06-01","2026-06-02"];
  const clicked = reduceFlow(undefined, "", {name, dates:[dates[0]], end:dates[2]},
    sites, observe, {date:dates[1],id:"23",week:true});
  expect(reduceFlow(clicked, "春の広場のそのまま夕方の人通り", {name,dates}, sites, observe))
    .toMatchObject({days:[dates[1]],compare:"2026-05-25",from:16,to:18});
});
