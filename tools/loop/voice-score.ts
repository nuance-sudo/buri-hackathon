import type { Location } from "../../src/contracts/models.js";
import { cameraNames } from "../../src/conversation/assist.js";
import { interpretDraft } from "../../apps/web/src/conversation/assist-draft.js";
import { initialSelection } from "../../apps/web/src/conversation/selection-state.js";
import { normalizeSpeech } from "../../apps/web/src/conversation/voice-normalize.js";

const sites = cameraNames.map((displayName, i) => ({
  displayName, locationId: String(i + 1).padStart(2, "0"), locationType: "camera" as const,
  latitude: 36.69, longitude: 137.21, areaId: "1", supportsAttributes: true,
})) as Location[];
const today = "2026-06-13";
const base = initialSelection(sites, today);
const calendar = { today, latest: today, observed: new Set([today, "2026-06-12"]), predicted: new Set<string>() };

function conditions(text: string) {
  const d = interpretDraft(text, base, sites, calendar);
  const { date, hour, from, to, metric, age } = d.plan;
  return { places: d.groups.map(group => group.map(p => p.locationId)), card: d.card,
    date, hour, from, to, metric, age, explicit: [d.hasDate, d.timeGiven, d.ageGiven],
    issue: d.issue, review: d.review, incomplete: d.incomplete };
}

function edits(reference: string, actual: string) {
  const row = Array.from({ length: reference.length + 1 }, (_, i) => i);
  for (const c of actual) {
    let previous = row[0]++;
    for (let j = 1; j < row.length; j++) {
      const old = row[j];
      row[j] = Math.min(old + 1, row[j - 1] + 1, previous + Number(reference[j - 1] !== c));
      previous = old;
    }
  }
  return row[reference.length];
}

export function score(reference: string, raw: string) {
  const expected = conditions(reference);
  function evaluate(text: string) {
    const parsed = conditions(text);
    const ids = new Set(expected.places.flat());
    return { text, errors: edits(reference, text), parsed,
      placesMatch: JSON.stringify(parsed.places) === JSON.stringify(expected.places),
      extraPlaces: parsed.places.flat().filter(id => !ids.has(id)),
      conditionsMatch: JSON.stringify(parsed) === JSON.stringify(expected) };
  }
  return { reference, expected, raw: evaluate(raw), corrected: evaluate(normalizeSpeech(raw)) };
}
