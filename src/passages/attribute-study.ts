import { CORE_HOURS } from "../contracts/constants.js";
import { camelCaseRow } from "../contracts/models.js";
import type { PedestrianCount } from "../contracts/models.js";
import { attributeHour, comparisonDates } from "./attributes.js";
import type { Day, Dimension } from "./attributes.js";
import { attributeBaselines, attributeFeatures } from "./attribute-features.js";
import { fitRidge } from "./attribute-regression.js";
import { digest, history, normalize, rangeTargets, selectVersion, timestampJst } from "./receipts.js";
import type { Camera, Range, Target } from "./receipts.js";

const shift = (day: string, n: number) => new Date(Date.parse(day) + n * 86400000).toISOString().slice(0, 10);
const issue = (day: string) => timestampJst(shift(day, -1) + "T21:10:00+09:00");
export const dimensions = ["age", "sex"] as const;

export interface Study extends Range {
  root: string;
  asOf: string;
  archiveVersion?: string;
  cameras: Camera[];
}

interface Observation {
  total: number | null;
  age: Day;
  sex: Day;
}

// Resolve each camera-day separately at each issue, including during training.
// Only the explicitly named, first imported edition can be replayed without proof of timely arrival.
export function ledger({ root, asOf, archiveVersion }: Pick<Study, "root" | "asOf" | "archiveVersion">) {
  const freeze = timestampJst(asOf);
  const records = new Map<string, ReturnType<typeof history>>();
  const observations = new Map<string, Observation[]>();
  function read(target: Target, cutoff?: string): Observation[] {
    const { date, camera } = target;
    const key = camera.location_id + "/" + date;
    if (!records.has(key)) records.set(key, history(root, target).filter(r => r.fetched_at_jst <= freeze));
    const receipts = records.get(key)!;
    const replay = cutoff !== undefined && archiveVersion !== undefined;
    const versions = selectVersion(receipts, replay || !cutoff ? freeze : timestampJst(cutoff));
    const receipt = replay ? versions.firstAvailable : versions.selected;
    if (replay && receipt && receipt.original_dataset_version !== archiveVersion) {
      throw new Error("Expected the first available CSV to belong to the requested archive: " + key);
    }
    const version = key + "/" + receipt?.content_sha256;
    if (!observations.has(version)) {
      const rows = receipt?.status === "available" ? normalize(root, target, receipt) : [];
      observations.set(version, Array.from({ length: 24 }, (_, hour) => {
        const row = rows[hour] ? camelCaseRow(rows[hour]) as unknown as PedestrianCount : undefined;
        return {
          total: row?.qualityFlag === "ok" ? row.passingCount : null,
          age: attributeHour(date, row, "age", camera.supports_attributes),
          sex: attributeHour(date, row, "sex", camera.supports_attributes),
        };
      }));
    }
    return observations.get(version)!;
  }
  return { read, fingerprint: () => digest(JSON.stringify([...records])) };
}

function mean(values: (number | null)[]) {
  const valid = values.filter(v => v !== null);
  return valid.length ? valid.reduce((a, b) => a + b, 0) / valid.length : null;
}

function group(weeks: Day[]) {
  const features = attributeFeatures(weeks);
  return { baseline: features ?? attributeBaselines(weeks), features };
}

export function inputs(read: ReturnType<typeof ledger>["read"], { date, camera }: Target) {
  const cutoff = issue(date);
  const prior = (day: string) => read({ date: day, camera }, cutoff);
  const weeks = comparisonDates(date).map(prior);
  const recent = Array.from({ length: 7 }, (_, i) => prior(shift(date, -2 - i)));
  return CORE_HOURS.map(hour => {
    const totals = weeks.map(day => day[hour].total);
    const average = mean(totals);
    const lag = recent.map(day => day[hour].total);
    const base = average === null ? null : [average, totals[0] ?? average, lag[0] ?? average, mean(lag) ?? average];
    const age = group(weeks.map(day => day[hour].age));
    const sex = group(weeks.map(day => day[hour].sex));
    const extra = [age.features, sex.features].flatMap(f => f ? [...f.mean, ...f.shares, f.coverage] : []);
    const extended = base && age.features && sex.features ? [...base, ...extra] : null;
    return { hour, base, extended, age, sex };
  });
}

type Slot = ReturnType<typeof inputs>[number];

function train(options: Study, read: ReturnType<typeof ledger>["read"]) {
  const { cameras, from } = options;
  const range = { from: shift(from, -57), to: shift(from, -2) };
  const samples: { x: number[]; y: number }[] = [];
  const paired: { x: number[]; y: number }[] = [];
  const totalsOnly: typeof samples = [];
  const cutoff = issue(from);
  for (const target of rangeTargets(range, cameras)) {
    const labels = read(target, cutoff);
    for (const { hour, base, extended } of inputs(read, target)) {
      const y = labels[hour].total;
      if (!base || y === null) continue;
      if (extended) {
        samples.push({ x: base, y });
        paired.push({ x: extended, y });
      } else {
        totalsOnly.push({ x: base, y });
      }
    }
  }
  const training = paired.length ? samples : totalsOnly;
  if (!training.length) throw new Error("No training rows at the issue cutoff. Check the receipt history.");
  return {
    training: { ...range, cutoff, samples: training.length, paired: paired.length },
    plain: fitRidge(training), withAttributes: paired.length ? fitRidge(paired) : null,
  };
}

function predict(slot: Slot, model: ReturnType<typeof train>) {
  const plain = slot.base && model.plain(slot.base);
  const estimate = slot.extended && model.withAttributes?.(slot.extended);
  const withAttributes = estimate ?? plain;
  function predictGroup(dimension: Dimension) {
    const { features, baseline } = slot[dimension];
    const predicted = features && plain !== null
      ? features.shares.map(share => plain * features.coverage * share) : null;
    return { previous: baseline.previous, mean: baseline.mean, predicted,
      shares: features?.shares ?? null, coverage: features?.coverage ?? null, weeks: features?.weeks ?? null };
  }
  return { plain, withAttributes, used: estimate != null, age: predictGroup("age"), sex: predictGroup("sex") };
}

export interface Result {
  date: string;
  location: string;
  hour: number;
  actual: Observation;
  forecast: ReturnType<typeof predict>;
}

export function study(options: Study, record: (result: Result) => void) {
  const targets = rangeTargets(options, options.cameras);
  if (timestampJst(options.asOf) < issue(options.to)) throw new Error("Freeze precedes the last issue");
  const data = ledger(options);
  const model = train(options, data.read);
  for (const target of targets) {
    const slots = inputs(data.read, target);
    const actuals = data.read(target);
    for (const slot of slots) {
      record({ date: target.date, location: target.camera.location_id, hour: slot.hour,
        actual: actuals[slot.hour], forecast: predict(slot, model) });
    }
  }
  return { training: model.training, receiptsSha256: data.fingerprint() };
}
