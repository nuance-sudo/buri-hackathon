import type { Day } from "./attributes.js";

export interface AttributeBaselines {
  previous: number[] | null;
  mean: number[] | null;
}

export interface AttributeFeatures {
  previous: number[] | null;
  mean: number[];
  shares: number[];
  coverage: number;
  weeks: number;
}

const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

function validDays(weeks: readonly Day[]): (Day & { counts: number[] })[] {
  if (weeks.length !== 4) throw new RangeError("Expected 4 weeks, ordered from the previous week.");
  return weeks.filter((day): day is Day & { counts: number[] } =>
    (day.status === "ok" || day.status === "zero") && day.counts !== null);
}

function baselinesOf(weeks: readonly Day[], valid: readonly { counts: number[] }[]): AttributeBaselines {
  const first = weeks[0];
  const previous = (first.status === "ok" || first.status === "zero") && first.counts !== null
    ? [...first.counts] : null;
  const mean = valid.length === 0 ? null
    : valid[0].counts.map((_, i) => sum(valid.map(day => day.counts[i])) / valid.length);
  return { previous, mean };
}

export function attributeBaselines(weeks: readonly Day[]): AttributeBaselines {
  return baselinesOf(weeks, validDays(weeks));
}

export function attributeFeatures(weeks: readonly Day[]): AttributeFeatures | null {
  const valid = validDays(weeks);
  const { previous, mean } = baselinesOf(weeks, valid);
  if (mean === null) return null;
  const totals = mean.map((_, i) => sum(valid.map(day => day.counts[i])));
  const classified = sum(totals);
  if (classified === 0) return null;
  const total = sum(valid.map(day => day.total ?? 0));
  return {
    previous, mean, shares: totals.map(count => count / classified),
    coverage: total > 0 ? classified / total : 0, weeks: valid.length,
  };
}
