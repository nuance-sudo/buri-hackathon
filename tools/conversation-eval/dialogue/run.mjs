// Offline closed-loop evaluation. Run from the repository root.
import assert from "node:assert/strict";
import { isDeepStrictEqual } from "node:util";
import { execFileSync } from "node:child_process";
import { readFileSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { createRequire } from "node:module";
import { build } from "esbuild";
import { fixture } from "../replay.mjs";
import { ages, count, date, dates, dialogues, hash, hours, ids, initial, version } from "./dataset.mjs";

const split = process.argv[2] ?? "dev";
assert.ok(["export", "dev", "holdout", "context"].includes(split), "Use export, dev, holdout or context");
const root = resolve(".artifacts/conversation");
mkdirSync(root, { recursive: true });
const out = mkdtempSync(root + "/dialogue-");
console.log(out);
const context = split === "context" ? await import("./context.mjs") : null;
const cases = context ? context.contextCases() : dialogues();
const save = (name, rows) => writeFileSync(out + "/" + name + ".jsonl", rows.map(r => JSON.stringify(r)).join("\n") + "\n");
const inputs = d => ({ id: d.id, initial: d.initial, turns: d.turns.map(({ id, input }) => ({ id, input })) });
for (const part of split === "export" ? ["dev", "holdout"] : [split]) {
  const group = cases.filter(d => d.split === part);
  save(part + ".inputs", group.map(inputs));
  save(part + ".gold", group);
}
writeFileSync(out + "/manifest.json", JSON.stringify({ version, hash, split,
  ...(context ? { contextHash: context.contextHash } : {}), today: date(24), initial,
  dialogues: cases.length, steps: cases.flatMap(d => d.turns).length }, null, 2));
if (split === "export") {
  save("counts", dates.flatMap(day => ids.map(site => ({ day, site, hours,
    observed: Object.fromEntries(ages.map(age => [age ?? "all", hours.map(h => count(site, day, h, age))])),
    forecast: day === date(24) ? hours.map(h => count(site, day, h, null, true)) : null }))));
  process.exit(0);
}

const { routeTurn } = await import("../../../dist/conversation/router.js");
const { turn, expectedTool } = await import("../../../dist/conversation/contract.js");
const records = new Map(process.argv[3] ? readFileSync(process.argv[3], "utf8").trim().split("\n").map(line => {
  const r = JSON.parse(line);
  return [r.id, r];
}) : []);
if (records.size) assert.equal(split, "dev");
const { dispatchRequest, dispatch } = await import("../../../dist/conversation/dispatch.js");
let current, replayError;
const outfile = out + "/client.cjs";
await build({ stdin: { resolveDir: process.cwd(), contents: `
  export {createConversation} from "./apps/web/src/conversation/conversation.js";
  export {resolveTurn, assertPlan} from "./apps/web/src/conversation/decision.ts";
  export {applyAutomatic} from "./apps/web/src/conversation/automatic.ts";
  export {presentationFor} from "./apps/web/src/conversation/presentation.ts";
  export {difficulty} from "./apps/web/src/conversation/difficulty.ts";
  export {periodAnswer} from "./apps/web/src/conversation/period-answer.ts";
  export {initialSelection, selectSite, selectDay, selectHour} from "./apps/web/src/conversation/selection-state.ts";
  export function install(handler) { transport = handler; }
` }, bundle: true, platform: "node", outfile,
  define: { "import.meta.env": JSON.stringify({ VITE_PUBLIC_SITE: "true", VITE_SELECTIVE_DECISIONS: String(!!records.size),
    VITE_DIALOGUE_ROUTING: process.argv[4] === "--primary-only" ? "false" : "true",
    VITE_CONVERSATION_ORIGIN: "https://example.fn.lambda-web.ap-northeast-1.on.aws" }) },
  banner: { js: "let transport; const fetch = (...args) => transport(...args);" } });
const app = createRequire(import.meta.url)(outfile);
app.install(async (_, init) => {
  const body = JSON.parse(init.body);
  if (body.directSpans || body.dispatch) {
    try {
      const row = records.get(current.id);
      assert.ok(row && row.text === body.text && !current.route, current.id);
      if (body.directSpans) {
        assert.ok(row.direct, "Missing primary selector replay: " + current.id);
        current.route = "direct";
        return Response.json(row.direct);
      }
      current.route = row.choice;
      current.changedBase = !isDeepStrictEqual(row.base, body.base);
      return Response.json(await dispatch(dispatchRequest.parse(body), async () => ({ route: { choice: row.choice } }),
        async () => { assert.ok(row.refs); return row.refs; }));
    } catch (error) { replayError = error; throw error; }
  }
  const input = turn.parse(body);
  assert.equal(input.analysisOnly, true);
  const reject = async () => { throw Error("Forbidden model call"); };
  return Response.json(await routeTurn(input, init.signal, {
    analyze: async t => expectedTool(t), decide: reject, review: reject, resolve: reject,
  }));
});
function scenario() {
  const data = fixture(), today = date(24);
  data.version = version;
  data.calendar = { today, latest: today, observed: new Set(dates), predicted: new Set([today]) };
  data.days = data.measured = new Map(dates.map(day => [day, { hasAttributes: true,
    observe: (site, h, age) => count(site.locationId, day, h, age) }]));
  data.predictions = new Map([[today, { sites: data.sites.map(site => ({ ...site,
    predictions: { latest: Array.from({ length: 24 }, (_, h) => count(site.locationId, today, h, null, true)) },
  })) }]]);
  return data;
}
function state(p) {
  const pair = p.baseline === "pair" && p.slots;
  return { sites: p.areaIds ? p.areaIds.map(id => "area:" + id) : p.places.map(s => s.locationId),
    date: p.date, age: p.age, forecast: !!p.forecast, metric: pair ? "pair" : p.metric,
    window: pair || (p.metric === "hour" ? [p.hour] : [p.from, p.to]) };
}
function reason(r) {
  const msg = r.notice ?? r.question ?? "";
  if (r.clarify === "end" || /何時台まで/.test(msg)) return "endHour";
  if (r.clarify === "attribute" || /年代|性別|属性/.test(msg)) return "attribute";
  if (/どの2日|どの日付・時刻・地点/.test(msg)) return "baseline";
  if (/日付|実測のある|収録されていません/.test(msg)) return "date";
  if (/比べますか|比較対象/.test(msg)) return "baseline";
  if (/時台|観測時間|時刻/.test(msg)) return "time";
  return r.issue === "unknown" ? "intent" : r.clarify ?? "other";
}
const numeric = cell => {
  const m = String(cell).replaceAll(",", "").match(/^([+-]?[0-9.]+)件$/);
  return m ? Number(m[1]) : null;
};
function observe(engine, r, answer, result) {
  const s = state(result);
  if (r.manual) return { state: s, action: "map" };
  if (r.issue) return { state: s, action: "clarify", reason: reason(r) };
  if (r.comparison?.kind === "dates") {
    const row = answer.table?.rows[0] ?? [];
    const explain = answer.label === "日付別の差と背景";
    const percent = answer.body.match(/（([+-]?[0-9.]+)%）/);
    return { state: s, action: explain ? "explain" : "dates", prior: answer.table?.head[1],
      values: row.slice(1, 3).map(numeric), value: numeric(row[3]), percent: percent ? Number(percent[1]) : null,
      ...(explain && { qualified: /断定できません/.test(answer.body) }) };
  }
  if (r.tool?.operation === "hours") return { state: s, action: "hours", value: numeric(answer.table?.rows[0]?.at(-1)) };
  if (r.mode === "agent" || r.comparison || ["rank", "event", "usual", "weather", "tram", "map"].includes(result.view) || result.areaIds)
    return { state: s, action: r.operation ?? result.view };
  const values = result.places.map(site => engine.read(result, site));
  if (result.view === "compare" && values.length === 2)
    return { state: s, action: "places", value: Math.abs(values[0] - values[1]) };
  return { state: s, action: r.format ?? (result.view === "chart" ? "chart" : "read"), value: values[0] };
}
async function play(dialogue) {
  const data = scenario(), log = [], rows = [];
  let base = app.initialSelection(data.sites, date(24), version);
  assert.deepEqual(state(base), dialogue.initial);
  for (const { id, input } of dialogue.turns) {
    current = { id };
    const engine = app.createConversation(data, [data.sites[16], data.sites[19]], log);
    const before = state(base), signal = AbortSignal.timeout(5000);
    const manual = input.type !== "say", text = input.text ?? "";
    let risk, actual;
    try {
      const last = log.at(-1);
      const format = !manual && last?.result === base && app.presentationFor(text, last);
      if (format) {
        last.format = format;
        actual = observe(engine, { ...last.request, format }, last.answer, base);
      } else {
        let r;
        if (manual) {
          const task = {
            site: () => app.selectSite(base, data.sites[+input.value - 1]),
            hour: () => app.selectHour(base, +input.value),
            day: () => app.selectDay(base, date(input.value), false, true),
            forecast: () => app.selectDay(base, base.date, true, false),
          }[input.type]();
          r = { task: engine.prepare(task), mode: "component", manual };
        } else {
          const req = await engine.route(text, base, signal);
          risk = app.difficulty(text, req)?.reason;
          r = await app.resolveTurn({ text, req, base, log, signal, phase: "submit", reroute: engine.route,
            auth: { token: "fixture", onUnauthorized: () => {} } });
          if (r.action) r = await app.applyAutomatic(req, r.action, base, signal, engine);
        }
        if (!r.issue) app.assertPlan(r.task, data.sites);
        const answer = r.comparison ? app.periodAnswer(data, r.task, r.comparison, r.context, engine.name)
          : r.mode === "agent" ? engine.fallback(r, base) : { body: engine.concise(r.task) };
        const issue = r.issue || answer.issue;
        const result = issue ? base : { ...(answer.mapState || r.task), version, zoom: 0, revision: base.revision + 1 };
        actual = observe(engine, { ...r, issue }, answer, result);
        if (manual && last?.manual) log.pop();
        log.push({ query: text, request: r, result, answer, issue, manual, mode: r.mode, comparison: r.comparison,
          resume: r.issue === "notice" ? { ...r.task, blocked: null } : null, clarify: r.clarify, resumeForecast: r.resumeForecast });
        base = result;
      }
    } catch (e) {
      actual = { state: before, action: "error", message: String(e.message) };
    }
    if (replayError) throw replayError;
    rows.push({ ...current, before, actual, risk });
  }
  return rows;
}
const predictions = [];
for (const d of cases.filter(d => d.split === split)) predictions.push(...await play(inputs(d)));
save("predictions", predictions);
execFileSync(process.env.STICKLER_PYTHON ?? "python3", ["tools/stickler/dialogue.py", out, split], { stdio: "inherit" });
if (predictions.some(p => p.actual.action === "error")) process.exitCode = 1;
