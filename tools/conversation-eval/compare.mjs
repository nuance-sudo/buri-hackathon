import { checkStickler, report } from "../stickler/report.mjs";
import { writeFileSync, appendFileSync } from "node:fs";
import { join } from "node:path";
import { directScore } from "./direct-score.mjs";
import { replay } from "./replay.mjs";
import { createTrial } from "./extraction.mjs";
import { turn } from "../../dist/conversation/contract.js";

function assess(row, result, dataset, arm) {
  const ops = dataset.conditionLabel(row.id), values = dataset.conditionValues(row.id);
  const spans = dataset.spans(row.id), gold = { purpose: row.intent };
  const coverage = [];
  for (const [field, op] of Object.entries(ops)) {
    const positions = spans[field] ?? [];
    gold["mentioned_" + field] = positions.length ? "yes" : "no";
    gold["op_" + field] = op;
    const value = values[field];
    if (value && ["time","metric","baseline","forecast"].includes(field)) {
      gold["meaning_" + field] = field === "forecast" ? value === "true" ? "forecast" : "observed" :
        field === "time" ? value.startsWith("h") ? "hour" : value.split(":")[0] : value;
    }
    if (!positions.length && result.requests) gold["span_" + field] = "none";
    if (!positions.length || arm !== "B") continue;
    const start = positions[0][0], end = positions.at(-1)[1];
    const id = "T" + start + "_" + end;
    gold["span_" + field] = id;
    gold["sentence_" + field] = "S" + ([...row.text.matchAll(/[^。！？!?\n]+/gu)]
      .filter(m => m[0].trim()).findIndex(m => m.index <= start && start < m.index + m[0].length));
    coverage.push({ field, id, present: result.candidates?.includes(id) ?? false,
      selected: result.firstFields?.["span_" + field]?.choice === id });
  }
  result.coverage = coverage;
  result.judgments = [];
  for (const [key, { choice, confidence }] of Object.entries(result.firstFields ?? {})) {
    const field = key.split("_")[1];
    if (key.startsWith("value_")) gold[key] = ops[field] === "SET" ?
      Object.keys(result.options[field] ?? {}).find(id => result.options[field][id] === values[field]) : "unavailable";
    if (!Object.hasOwn(gold, key)) continue;
    if (result.required && !result.required.includes(key)) continue;
    const reviewed = result.reviewed?.[key];
    result.judgments.push({ key, confidence, correct: choice === gold[key],
      ...(reviewed !== undefined && { afterReview: reviewed === gold[key] }) });
  }
}

export function diagnostics(results) {
  const spans = results.flatMap(r => r.coverage ?? []);
  const bands = {}, highConfidenceErrors = [];
  const changes = { reviewed: 0, corrected: [], degraded: [] };
  for (const r of results) for (const {key, confidence, correct, afterReview} of r.judgments ?? []) {
    if (afterReview !== undefined) {
      changes.reviewed++;
      if (!correct && afterReview) changes.corrected.push({ id: r.id, key });
      if (correct && !afterReview) changes.degraded.push({ id: r.id, key });
    }
    const group = key.split("_")[0];
    const band = confidence == null ? "missing" : (Math.min(9, Math.floor(confidence * 10)) / 10).toFixed(1);
    const bin = (bands[group] ??= {})[band] ??= { correct: 0, total: 0 };
    bin.total++;
    if (correct) bin.correct++;
    else if (confidence >= .9) highConfidenceErrors.push({ id: r.id, key, confidence });
  }
  const sweep = [null,.7,.8,.9,.95].map((threshold, index) => {
    let flagged = 0, missed = 0, unnecessary = 0, total = 0;
    for (const r of results) {
      if (!r.judgments?.length || r.probe) continue;
      total++;
      const wrong = r.judgments.some(j => !j.correct);
      const request = r.sweep?.[index] ?? (r.conflict || r.judgments.some(j => j.confidence == null ||
        (threshold !== null && j.confidence <= threshold)));
      if (request) flagged++;
      if (wrong && !request) missed++;
      if (!wrong && request) unnecessary++;
    }
    return { threshold, total, flagged, missed, unnecessary };
  });
  return { bands, highConfidenceErrors, reviewChanges: changes, sweep, spans: { total: spans.length,
    present: spans.filter(s => s.present).length, selectedWhenPresent: spans.filter(s => s.present && s.selected).length } };
}

export async function compare(args, data, app, output) {
  data.validateV3();
  if (!args.ergo && !args.freeze) checkStickler();
  const stage = args.ergo ? "ergo" : args.split;
  const rows = args.ergo ? data.analysisHoldout : data.examples.filter(r => r.split === stage);
  const trial = await createTrial({ ...args, stage, output, threshold: args.threshold === undefined ? undefined : Number(args.threshold),
    config: { ids: rows.map(r => r.id) } });
  if (!trial) return;
  const records = args.decisionsOnly ? { B: [] } : { A: [], B: [] };
  const failures = { A: 0, B: 0 };
  paired: for (const [index, row] of rows.entries()) {
    const arms = args.decisionsOnly ? ["B"] : index % 2 ? ["B","A"] : ["A","B"];
    for (const arm of arms) {
      if (trial.usage().exhausted) break;
      const event = {}, routed = arm === "A" ? event : {};
      const start = performance.now(), before = trial.usage();
      let input, reply, extracted;
      const r = { id: row.id, arm };
      try {
        const completed = await replay(app, row, async body => {
          input = turn.parse(body);
          reply = await trial.route(input, routed, arm);
          return reply;
        }, true, { enabled: true, input: t => { input = turn.parse(t); },
          extract: arm === "B" ? async body => (extracted = await trial.extract(body, event)) : undefined });
        r.answer = completed.answer;
        r.local = completed.local && !extracted;
        r.filled = completed.filled;
        r.final = completed.localPurpose ?? routed.trace?.finalPurpose ?? extracted?.purpose ?? input?.purpose;
        if (args.ergo && !reply?.analysis) {
          r.reason = "skippedAnalysis";
          delete r.answer;
        }
      } catch (error) {
        r.reason = "failed";
        // Never persist arbitrary provider messages, prompts or credentials.
        const status = /^Decision HTTP (\d{3})$/.exec(error.message);
        r.failure = status ? "http" + status[1] : ["TimeoutError","AbortError","AccessDeniedException",
          "ThrottlingException","ValidationException"].includes(error.name) ? error.name : "invalidOrUnavailable";
        if (args.directSpans) {
          const blocked = event.requests?.at(-1)?.blocked;
          if (blocked) r.failure = blocked;
          else if (["Invalid decision", "Out of domain", "Incomplete choices"].includes(error.message) ||
            error instanceof SyntaxError) r.failure = "invalidAnswer";
        }
      }
      r.durationMs = performance.now() - start;
      if (args.directSpans) {
        r.requests = event.requests ?? [];
        r.sentenceCount = event.sentenceCount;
        r.invalidFields = event.invalidFields;
      }
      r.firstFields = event.first;
      r.reviewed = event.reviewed;
      r.candidates = event.candidates;
      r.required = event.required;
      r.sweep = stage === "calibration" ? event.sweep : undefined;
      r.conflict = event.conflict;
      r.first = event.first?.purpose?.choice;
      r.confidence = event.first?.purpose?.confidence;
      r.reason ??= routed.trace?.reason ?? (r.local ? "local" : "clarify");
      const specs = input?.conditions ?? [];
      r.options = Object.fromEntries(specs.map(s => [s.field, Object.fromEntries(s.candidates.map(c => [c.id,c.value]))]));
      const changes = arm === "B" ? extracted?.picks?.map(p => ({ ...p,
        id: reply?.conditions?.find(c => c.field === p.field && c.op === p.op)?.id ??
          (input && !reply && specs.find(s => s.field === p.field && s.op === p.op)?.candidates[0]?.id) })) : reply?.conditions ??
        (r.local && specs.map(s => ({ ...s, id: s.candidates[0]?.id })));
      if (changes) r.choices = changes.map(({field, op, id}) => ({ field, op, ...(op === "SET" &&
        { value: r.options[field]?.[id] }) }));
      const measured = trial.usage();
      const delta = key => Object.fromEntries(Object.entries(measured[key]).map(([k,v]) => [k,v - before[key][k]]));
      r.calls = delta("calls");
      r.simulated = delta("simulated");
      if (arm === "A" && input && !r.calls.decide && !r.simulated.decide && !measured.exhausted) {
        r.probe = { calls: Number(!!args.live), simulated: Number(!args.live) };
        try {
          const first = await trial.probe(input);
          r.first = first.choice;
          r.confidence = first.confidence;
        } catch { r.probe.failed = true; }
        r.probe.reservedJPY = trial.usage().reservedJPY - measured.reservedJPY;
      }
      r.reservedJPY = trial.usage().reservedJPY - before.reservedJPY;
      if (!args.ergo) assess(row, r, data, arm);
      records[arm].push(r);
      appendFileSync(join(output, "results.jsonl"), JSON.stringify(r) + "\n");
      failures[arm] = r.failure || r.probe?.failed ? failures[arm] + 1 : 0;
      if (args.live && failures[arm] >= 3) {
        console.error("Repeated failures in arm " + arm + ", stopping the trial");
        process.exitCode = 1;
        break paired;
      }
    }
  }
  const summaries = {};
  for (const [arm, results] of Object.entries(records)) {
    const summary = data.score(args.ergo ? "baseline" : "conditions", rows, results, trial.threshold, !!args.live, data);
    summary.goalAchieved = args.live && stage === "holdout" && summary.complete && !trial.usage().exhausted ?
      summary.initial.correct >= 91 : null;
    Object.assign(summary, diagnostics(results));
    if (args.directSpans) summary.direct = directScore(rows, results, summary, !!args.live, data.spans);
    if (stage !== "calibration") delete summary.sweep;
    if (args.ergo) summary.skippedAnalysis = results.filter(r => r.reason === "skippedAnalysis").map(r => r.id);
    summaries[arm] = summary;
    console.log(arm, "task", summary.task, "initial", summary.initial, "spans", summary.spans);
  }
  const changed = args.decisionsOnly ? undefined : rows.filter((row,i) => records.A[i] && records.B[i] &&
    !!summaries.A.failureIds.task?.includes(row.id) !== !!summaries.B.failureIds.task?.includes(row.id)).map(row => row.id);
  writeFileSync(join(output, "summary.json"), JSON.stringify({ stage, mode: args.live ? "live" : "offline",
    ...trial.usage(), changed, summaries }, null, 2));
  if (!args.ergo && !trial.usage().exhausted && Object.values(records).every(rs => rs.length === rows.length))
    report(output, data);
  if (trial.usage().exhausted || Object.values(records).some(rs => rs.some(r => r.reason === "failed"))) process.exitCode = 1;
}
