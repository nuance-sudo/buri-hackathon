// Independent scenario expectations derived from the fixture table.
import { generate } from "./generated.mjs";
import { tasks } from "./cases.mjs";
import { summarize } from "./score.mjs";
import { styles } from "./actor.mjs";

const date = "2026-06-06";
const base = { date, places: ["09"], age: 3, hour: 15, metric: "hour" };
const setup = ["6月6日のマルート前の30代を15時台で"];
const at = (hour, patch = {}) => ({ ...base, hour, ...patch });
const span = (from, to, metric = "sum") => at(from, { from, to, metric });
const ask = value => ({ action: "ask", value });
const finish = decision => ({ action: "finish", decision });
const reading = (state, value) => ({ state, readings: [{ place: "09", label: "マルート前", value }] });
const step = (text, state, display, extra = {}) => ({ text, intent: "read.value", state, display, ...extra });
const correction = "17時。やっぱり13時台で。";
const metric = "平均で。やっぱりトータルで。";
const range = "12時から合計で";
const resume = "14時台まで";
const clearTime = "時間指定だけ外して";
const day = span(5, 23);
const total = span(12, 14);
const clearAge = { ...base, age: null };
const reset = { date: "2026-06-13", places: ["17"], hour: 11, age: null, metric: "hour" };

const extraTasks = [
  {
    id: "correction", setup, goals: [
      "6月6日マルート前の30代を17時台で調べるつもりだったが、13時台に変更したい。変更後の通過数を知りたい。最初の時刻と変更した時刻を自然な言い方で伝えてよい。",
      "今度は12〜14時台を調べたい。平均を取るつもりだったが合計にしたい。3時間の延べ通過数を知りたい。",
    ],
    scripts: [[ask(correction), finish("12件"), ask("12〜14時台の合計"), ask(metric), finish("25件")]],
    expectations: [reading(at(13), 12), reading(total, 25)],
  },
  {
    id: "release", setup, goals: [
      "時刻の絞り込みを外して一日の延べ通過数を知りたい。6月6日、マルート前、30代は維持する。",
      "時間と年代の絞り込みを変更したい。6月6日のマルート前、全年代の13時台の通過数を知りたい。",
    ],
    scripts: [[ask(clearTime), finish("118件"), ask("年齢関係なく13時台"), finish("100件")]],
    expectations: [reading(day, 118), reading(at(13, { age: null }), 100)],
  },
];

const regression = [
  step("総曲輪は？", at(15, { places: ["17"] }), /15時台.*30代/s),
  step("年齢関係なく", clearAge, /15時台.*全年代/s),
  step(clearTime, day, /5〜23時台 合計.*30代/s),
  step("13時と16時を比較", at(13, { slots: [13, 16], baseline: "pair" }), /13時台.*16時台/s,
    { intent: "compare.difference" }),
  step("13時から16時までの合計", span(13, 15), /13〜15時台 合計.*30代/s),
  step(range, base, /何時台まで|終了時台|終了.*時刻/s, { intent: "clarify", keepMap: true }),
  step("総曲輪は？", reset, /11時台.*全年代/s, { before: "clear", resetHistory: true }),
].map((item, i) => ({
  id: "regression-149-" + (i + 1), purpose: "149-regression", setup, steps: [item],
}));

const extraFixed = [
  { id: "extraction-correction", purpose: "correction", setup, steps: [
    step(correction, at(13), /13時台.*12件/s),
    step("12〜14時台の合計", total, /12〜14時台 合計.*25件/s),
    step(metric, total, /12〜14時台 合計.*25件/s),
  ] },
  { id: "extraction-release", purpose: "release", setup, steps: [
    step(clearTime, day, /5〜23時台 合計.*118件/s),
    step("1日の合計", day, /5〜23時台 合計.*118件/s),
  ] },
  { id: "extraction-pending", purpose: "pending", setup, steps: [
    step(range, base, /何時台まで|終了時台|終了.*時刻/s, { intent: "clarify", keepMap: true }),
    step(resume, total, /12〜14時台 合計.*25件/s),
  ] },
  { id: "extraction-manual", purpose: "manual", setup, steps: [
    step(range, base, /何時台まで|終了時台|終了.*時刻/s, { intent: "clarify", keepMap: true }),
    step(resume, at(14), /何時台から|開始時台|開始.*時刻/s, { intent: "clarify", keepMap: true, before: "previous-hour" }),
    step("総曲輪は？", at(14, { places: ["17"] }), /14時台.*30代/s),
  ] },
];

export function extractionCases(seed) {
  const generated = generate(seed);
  return {
    fixed: [...regression, ...extraFixed, ...generated.fixed],
    free: [tasks.find(t => t.id === "visit"), ...extraTasks, ...generated.free],
  };
}

export function pairedSchedule(cases, { trials, actor, style }) {
  return cases.flatMap((scenario, taskIndex) => Array.from({ length: trials }, (_, index) => {
    const assignment = style === "rotate" ? Object.keys(styles)[index % Object.keys(styles).length] : style;
    const selectedStyle = actor === "mock" ? "scripted" : assignment;
    const arms = (taskIndex + index) % 2 === 0 ? ["A", "B"] : ["B", "A"];
    return arms.map(arm => ({ scenario, index, selectedStyle, arm }));
  }).flat());
}

export function passedExtraction(event, arm) {
  if (event.input?.phase !== "submit") return false;
  return arm === "B" ? event.path === "extraction" :
    event.path === "conversation" && Array.isArray(event.input.conditions);
}

export function summarizeExtraction(rows) {
  const pairMap = new Map();
  for (const row of rows) {
    const pair = pairMap.get(row.pair) ?? {};
    pair[row.arm] = row;
    pairMap.set(row.pair, pair);
  }
  const metric = (armRows, arm) => {
    const usageTotals = key => armRows.reduce((totals, row) => {
      for (const [model, n] of Object.entries(row.usage?.[key] ?? {}))
        if (Number.isFinite(n)) totals[model] = (totals[model] ?? 0) + n;
      return totals;
    }, {});
    const free = armRows.filter(r => r.type === "free" && r.status !== "environment" && r.status !== "budget");
    const reached = row => row.steps.some(s => s.events?.some(e => passedExtraction(e, arm)));
    const sampled = armRows.flatMap(r => r.steps.filter(s => s.action === "ask" || s.command?.action === "ask").map(s => s.elapsedMs).filter(Number.isFinite)).sort((a, b) => a - b);
    const mid = Math.floor(sampled.length / 2);
    const clarifications = free.flatMap(row => row.steps.filter(s => s.clarification));
    const finishedPhases = free.flatMap(row => row.scores);
    return {
      ...summarize(armRows),
      extractionReached: { count: free.filter(reached).length, total: free.length },
      goalWithoutExtraction: { count: free.filter(r => r.status === "passed" && !reached(r)).length, total: free.length },
      outcomes: Object.fromEntries(["passed", "failed", "quit", "limit", "app-error", "environment", "budget"].map(status =>
        [status, armRows.filter(r => r.status === status).length])),
      changedOnClarification: { count: clarifications.filter(step => step.changedOnClarification).length, total: clarifications.length },
      finalConditionMismatch: { count: finishedPhases.filter(score => !score.conditions || score.next === false).length, total: finishedPhases.length },
      // The ledger counts requests reserved before transmission. Actor quota
      // reserves all three possible calls, while actorUsage reports observed calls.
      callCounts: usageTotals("calls"),
      simulatedCalls: usageTotals("simulated"),
      reservedJPY: armRows.reduce((sum, row) => sum + (row.usage?.reservedJPY ?? 0), 0),
      latency: { count: sampled.length, median: sampled.length ? (sampled[mid] + sampled[Math.floor((sampled.length - 1) / 2)]) / 2 : null,
        p95: sampled.length ? sampled[Math.ceil(.95 * sampled.length) - 1] : null },
    };
  };
  const paired = [...pairMap].filter(([, p]) => p.A && p.B && ![p.A.status, p.B.status].some(status => ["environment", "budget"].includes(status)));
  return {
    arms: { A: metric(rows.filter(r => r.arm === "A"), "A"), B: metric(rows.filter(r => r.arm === "B"), "B") },
    paired: {
      total: paired.length,
      AOnly: paired.filter(([, p]) => p.A.status === "passed" && p.B.status !== "passed").map(([id]) => id),
      BOnly: paired.filter(([, p]) => p.B.status === "passed" && p.A.status !== "passed").map(([id]) => id),
    },
  };
}
