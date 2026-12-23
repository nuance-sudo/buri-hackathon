// Resolve gold B+ decisions against validated decade buckets. No map writes.
// 70 denotes the open-ended 70+ bucket, never 70–79 alone.
export function ageGroups(candidates, selected, mode) {
  const required = {single:1, range:2, union:2, compare:2};
  if (!Object.hasOwn(required, mode) || selected.length !== required[mode]) return null;
  const groups = selected.map(index => {
    const value = candidates.find(c => c.field === "age" && c.index === index)?.value;
    if (value === "70歳以上") return 70;
    if (value === "0〜9歳") return 0;
    return /^[1-6]0代$/.test(value) ? Number(value.slice(0,-1)) : null;
  });
  if (groups.includes(null) || new Set(groups).size !== groups.length) return null;
  const [lo, hi] = groups;
  if (mode !== "range") return groups;
  if (hi < lo) return null;
  return Array.from({length: (hi-lo)/10+1}, (_,i) => lo + 10*i);
}

// Input is one validated Day from src/passages/attributes.ts.
export function ageResult(day, candidates, selected, mode) {
  const groups = ageGroups(candidates, selected, mode);
  if (!groups || !["ok","zero"].includes(day.status)) return null;
  const counts = groups.map(age => day.counts?.[age/10]);
  if (!counts.every(n => Number.isSafeInteger(n) && n >= 0)) return null;
  return mode === "compare" ? counts : counts.reduce((a,b) => a+b, 0);
}
