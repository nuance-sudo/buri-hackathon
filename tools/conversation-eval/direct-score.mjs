import { isDeepStrictEqual } from "node:util";

// These eight fields are the span questions, including fields answered "none".
const fields = ["place", "date", "forecast", "time", "age", "metric", "baseline", "ratio"];

export function directScore(rows, results, summary, live, spans) {
  const mentions = {
    specified: { total: 0, selected: 0, missed: 0, exact: 0, unavailable: 0, invalid: 0, missing: 0 },
    omitted: { total: 0, none: 0, falsePositive: 0, unavailable: 0, invalid: 0, missing: 0 },
  };
  const sentences = {
    single: { correct: 0, total: 0, observed: 0, rate: null },
    multiple: { correct: 0, total: 0, observed: 0, rate: null },
  };
  const candidates = { total: 0, max: 0, observed: 0 };
  const requests = { total: 0, bytes: 0, maxBytes: 0, maxQuestions: 0, maxChoices: 0, blocked: [] };
  const unchangedWrongAnswerIds = [], invalidAnswerIds = [], missingSpanIds = [];
  const failures = summary.failureIds;
  const taskFailures = new Set(failures.task ?? []);
  const records = new Map(results.map(record => [record.id, record]));
  const missingIds = [];
  for (const row of rows) {
    const r = records.get(row.id);
    // Count all case utterances, including unexecuted cases, in the breakdown.
    const count = r?.sentenceCount ?? [...row.text.matchAll(/[^。！？!?\n]+/gu)].filter(m => m[0].trim()).length;
    const group = count > 1 ? sentences.multiple : sentences.single;
    group.total++;
    if (!r) {
      missingIds.push(row.id);
      const anchors = spans(row.id);
      for (const field of fields) {
        const stats = anchors[field]?.length ? mentions.specified : mentions.omitted;
        stats.total++;
        stats.missing++;
      }
      continue;
    }
    group.observed++;
    if (!taskFailures.has(row.id)) group.correct++;
    if (taskFailures.has(row.id) && r.answer && !r.answer.clarify &&
        isDeepStrictEqual(r.answer.conditions, row.base)) unchangedWrongAnswerIds.push(row.id);
    if (r.failure === "invalidAnswer") invalidAnswerIds.push(row.id);

    const domain = new Set(r.candidates ?? []);
    const gold = new Map((r.coverage ?? []).map(entry => [entry.field, entry.id]));
    let missing = false;
    for (const field of fields) {
      const choice = r.firstFields?.["span_" + field]?.choice;
      const specified = gold.has(field);
      const stats = specified ? mentions.specified : mentions.omitted;
      stats.total++;
      if (r.invalidFields?.includes("span_" + field)) {
        stats.invalid++;
      } else if (choice === undefined) {
        stats.missing++;
        missing = true;
      } else if (choice === "unavailable") {
        stats.unavailable++;
      } else if (choice === "none") {
        if (specified) stats.missed++;
        else stats.none++;
      } else if (domain.has(choice)) {
        if (specified) {
          stats.selected++;
          if (gold.get(field) === choice) stats.exact++;
        } else stats.falsePositive++;
      } else stats.invalid++;
    }
    if (missing) missingSpanIds.push(row.id);
    if (r.candidates) {
      candidates.observed++;
      candidates.total += domain.size;
      candidates.max = Math.max(candidates.max, domain.size);
    }
    for (const req of r.requests ?? []) {
      requests.total++;
      requests.bytes += req.bytes;
      requests.maxBytes = Math.max(requests.maxBytes, req.bytes);
      requests.maxQuestions = Math.max(requests.maxQuestions, req.questions);
      requests.maxChoices = Math.max(requests.maxChoices, req.maxChoices);
      if (req.blocked) requests.blocked.push({ id: row.id, reason: req.blocked });
    }
  }
  for (const group of Object.values(sentences))
    group.rate = group.total ? group.correct / group.total : null;

  // The issue defines the thresholds for this specific 50-question calibration.
  // Unexecuted fields cannot be counted as omitted or treated as successful.
  const complete = summary.complete && rows.length === 50 && results.length === 50 &&
    missingIds.length === 0 && mentions.specified.total === 60 && mentions.omitted.total === 340 &&
    results.every(r => r.answer && !r.failure && r.calls?.decide >= 1 && r.calls.decide <= 2 &&
      r.requests?.length === r.calls.decide && !r.calls.review && !r.calls.analyze && !r.calls.actor && !r.calls.resolve) &&
    missingSpanIds.length === 0 && mentions.specified.invalid + mentions.omitted.invalid === 0 &&
    requests.blocked.length === 0;
  const unnecessary = (failures.unexpectedClarification ?? []).length;
  const criteria = {
    task: summary.task.correct >= 24 && summary.task.total === 50,
    unnecessaryClarification: unnecessary <= 24 && rows.filter(r => !r.expected.clarify).length === 46,
    unchangedOnAsk: summary.unchangedOnAsk.correct === 4 && summary.unchangedOnAsk.total === 4,
    wrongMap: !(failures.wrongMap ?? []).length,
    unchangedWrongAnswer: unchangedWrongAnswerIds.length === 0,
  };
  return {
    mentions, sentences, unchangedWrongAnswerIds, invalidAnswerIds, missingSpanIds, missingIds,
    candidates, requests, criteria, meetsCriteria: live && complete ? Object.values(criteria).every(Boolean) : null,
  };
}
