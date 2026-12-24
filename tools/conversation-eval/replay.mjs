// Browser-independent adapter. Consume the same synthetic conditions, parser,
// HTTP contract and read tools as the map. Never pass the expected label in.
export function fixture() {
  const dates = ["2026-06-13", "2026-06-06", "2026-05-30", "2026-05-23", "2026-05-16"];
  const sites = Array.from({ length: 27 }, (_, i) => ({
    locationId: String(i + 1).padStart(2, "0"), areaId: i < 13 ? "1" : "2", displayName: "Synthetic " + (i + 1),
  }));
  // Use the display name where the generic "南口" alias would match another camera.
  sites[9].displayName = "南口ロータリー";
  const days = new Map(dates.map((date, i) => [date, {
    hasAttributes: true,
    observe({ locationId: id }, hour, age) {
      if (age != null) return id === "09" && !i && age === 3 ? [3, 5, 12, 8][hour - 11] ?? 6 : 6;
      if (id === "20" && hour === 13) return i ? 253 : 298;
      if (id === "20" && hour === 14 && !i) return null;
      if (id === "20" && ((hour === 15 && !i) || (hour === 16 && i === 1))) return 0;
      if (id === "14" && hour === 11) return i ? 50 : 73;
      return [120, 100, 90, 80, 70][i];
    },
  }]));
  const latest = dates[0];
  const predictions = new Map([[latest, { sites: sites.map(site => ({
    ...site, predictions: { latest: Array(24).fill(233.86) },
  })) }]]);
  return {
    synthetic: true, access: [], sites, days, measured: days, predictions, weatherByDate: new Map(), version: "synthetic-ja-1",
    calendar: { today: latest, latest, observed: new Set(dates), predicted: new Set(predictions.keys()) },
    async ensureAccess() {}, async ensurePrior() {}, async ensure() {}, async ensureMeasurements() {}, async ensureUsual() {},
  };
}

function project(task, pair) {
  const { date, hour, metric, places, areaIds, forecast, age, view, from, to } = task;
  const site = areaIds ? "area:" + areaIds.join(",") : places.map(p => p.locationId).join(",");
  return {
    site, day: date, hour, age, forecast: !!forecast, metric,
    ...(["sum", "mean", "peak"].includes(metric) && { range: [from, to] }),
    ...(view === "event" && { baseline: "week" }), ...(view === "usual" && { baseline: "usual" }),
    ...(view === "rank" && { rankingArea: task.area ?? null }),
    ...(pair && { pair }),
  };
}

function number(cell) {
  const normalized = String(cell).normalize("NFKC").replaceAll(",", "");
  if (/欠測|算出不可|—/.test(normalized)) return null;
  if (normalized === "変化なし") return 0;
  const match = normalized.match(/^[+-]?\d+(?:\.\d+)?/);
  if (!match) throw Error("Unrecognized answer cell");
  return Number(match[0]) * (normalized.endsWith("減") ? -1 : 1);
}

function clarification(req) {
  if (req.clarify) return ({ rate: "baseline", end: "endHour", place: "point" })[req.clarify] ?? req.clarify;
  if (req.issue === "unknown") return "intent";
  const message = req.question ?? req.notice ?? "";
  if (/何時台まで/.test(message)) return "endHour";
  if (/年代・性別/.test(message)) return "attribute";
  if (/どの日付・時刻・地点/.test(message)) return "baseline";
  if (/割合で何を/.test(message)) return "intent";
  return "unknown";
}

function answer(engine, base, req) {
  if (req.issue === "unavailable") return {
    conditions: project(base, base.slots), operation: null, view: "unavailable",
    clarify: null, value: null, unit: null,
  };
  if (req.issue) return {
    conditions: project(base, base.slots), operation: null, view: "clarificationCard",
    clarify: clarification(req), value: null, unit: null,
  };
  const p = req.task;
  const result = (operation, view, value, unit) =>
    ({ conditions: project(p, req.slots), operation, view, clarify: null, value, unit });
  if (req.mode === "agent") {
    const output = engine.fallback(req, base);
    if (output.issue === "missing") return answer(engine, base, { issue: "unavailable" });
    const cell = output.table?.rows[0]?.at(-1);
    if (req.tool?.operation === "best" && output.mapState && output.focus && output.table) {
      const row = output.table.rows.find(([name]) => name === engine.name(output.focus));
      if (!row || row[1] !== output.mapState.hour + "時台") throw Error("Inconsistent recommendation");
      return { ...result("best", "recommendation", number(row[2]), engine.units(p)),
        conditions: project(output.mapState) };
    }
    if (req.tool?.operation === "share")
      return result("multiply", "parameterCard", number(cell), cell.slice(-1));
    if (["rate", "hours"].includes(req.tool?.operation)) {
      const rate = output.table.head.at(-1) === "増減率";
      return result(rate ? "rate" : "difference", "comparisonCard", number(cell), rate ? "%" : engine.units(p));
    }
    const qualified = req.analysis ? req.operation === "explain" && output.body?.includes("差 ") &&
      /特定できません|可能性があります/.test(output.advice) : /断定できません/.test(output.title);
    if (qualified && output.refs?.length) {
      const count = /から[0-9]+\/[0-9]+の([0-9,]+件)/.exec(output.body);
      if (count) return result("explain", "evidence", number(count[1]), "件");
    }
    return result(req.tool?.operation, "analysis", null, null);
  }
  if (p.areaIds) return result("lookup", "summary", number(engine.areaAnswer(p).table.rows[0][2]), engine.units(p));
  if (p.view === "event") return result("difference", "comparisonCard", engine.compareDays(p, p.places[0]).diff, engine.units(p));
  if (p.view === "usual") {
    const { head, rows } = engine.usualAnswer(p).table;
    return head.includes("差") ? result("difference", "comparisonCard", number(rows[0][head.indexOf("差")]), engine.units(p))
      : result("rate", "comparisonCard", number(rows[0].at(-1)), "%");
  }
  if (p.view === "rank") {
    const top = engine.order(p)[0];
    return { ...result("rank", "ranking", engine.read(p, top), engine.units(p)), leader: top.locationId };
  }
  if (p.view === "compare" && p.places.length === 2) {
    const [a, b] = p.places.map(site => engine.read(p, site));
    return result("difference", "comparisonCard", a == null || b == null ? null : Math.abs(a - b), engine.units(p));
  }
  const value = engine.read(p, p.places[0]);
  if (p.view === "chart" && p.metric === "hour") return result("series", "chart", value, engine.units(p));
  if (p.view === "chart" && p.metric === "peak") return result("peak", "chart", value, engine.units(p));
  return result(p.metric === "hour" ? "lookup" : p.metric, "summary", value, engine.units(p));
}

export async function replay(app, example, transport, analysis = false, trial = {}) {
  const { history, base: c, text } = example;
  const data = fixture();
  const place = id => data.sites.find(site => site.locationId === id);
  const area = c.site.startsWith("area:");
  const base = {
    date: c.day, hour: c.hour, from: c.range?.[0] ?? 5, to: c.range?.[1] ?? 23, age: c.age, forecast: c.forecast,
    metric: c.metric, view: c.baseline === "week" ? "event" : area ? "compare" : "when", baseline: c.pair ? "pair" : c.baseline,
    slots: c.pair, area: null, all: area, places: [place(area ? "09" : c.site)],
    ...(area && { areaIds: [c.site.slice(-1)] }),
  };
  const log = history.map(query => ({ query, result: base, answer: { slots: c.pair } }));
  const engine = app.createConversation(data, [place("17"), place("20")], log);
  const signal = AbortSignal.timeout(16000);
  const req = await engine.route(text, base, signal);
  let sent = false;
  app.setTransport(async (url, init) => {
    if (trial.extract && url === "./extraction") return Response.json(await trial.extract(JSON.parse(init.body)));
    if (sent || url !== "./conversation" || init.method !== "POST") throw Error("unexpected request");
    sent = true;
    return Response.json(await transport(JSON.parse(init.body), init.signal));
  });
  let resolved = await app.resolveTurn({ base, log, text, req, signal, phase: "submit",
    analysisData: analysis ? data : undefined, conditionsEnabled: trial.enabled, spanTrial: !!trial.extract, reroute: engine.route, onConditionInput: trial.input });
  // Match ConversationPanel.resolve: resolveTurn returns an action, not the
  // map state. Re-run the local operation before checking the committed plan.
  if (resolved.action) resolved = await app.applyAutomatic(req, resolved.action, base, signal, engine);
  if (!resolved.issue) app.assertPlan(resolved.task, data.sites);
  return { answer: answer(engine, base, resolved), local: !sent, localPurpose: resolved.purpose,
    filled: !resolved.issue && !!resolved.assumption };
}
