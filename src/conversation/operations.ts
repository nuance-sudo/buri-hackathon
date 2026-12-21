// Preserve observation precision until presentation. A zero baseline permits a
// difference, but never a percentage change. Both operands have the same unit.
export function compareValues(before: number | null, now: number | null) {
  if (before === null || now === null || !Number.isFinite(before) || !Number.isFinite(now)) {
    return { difference: null, percent: null };
  }
  const difference = now - before;
  return { difference, percent: before === 0 ? null : difference / before * 100 };
}

// Range endpoints are inclusive JST slots. A missing observation invalidates
// that entire interval, never a separate comparison of two named hours.
export function aggregateHours(from: number, to: number, metric: "sum" | "mean" | "hour",
  read: (hour: number) => number | null): number | null {
  if (!Number.isInteger(from) || !Number.isInteger(to) || from < 0 || to > 23 || to < from) return null;
  let total = 0;
  for (let hour = from; hour <= to; ++hour) {
    const value = read(hour);
    if (value == null || !Number.isFinite(value)) return null;
    total += value;
  }
  return metric === "mean" ? total / (to - from + 1) : total;
}
