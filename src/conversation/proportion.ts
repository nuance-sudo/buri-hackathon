// A proportion uses a caller-supplied factor. An observed change instead uses
// two readings. The output unit and rounding policy belong to this answer only.
export type ProportionParameters = {
  factor: number;
  outputUnit: "個" | "枚" | "件";
  rounding: "ceil" | "none";
};

export const isChangeRate = (text: string) =>
  /何%|何パーセント|どれだけ増減|増え方を率|増加した割合|増加率|増減率|減少率|伸び率|変化率|何割|何パー|何ポイント/.test(text);

export function parseProportion(q: string, previous?: ProportionParameters) {
  const text = q.normalize("NFKC").replace(/\s/g, "").replace(/−|マイナス/g, "-");
  const percentages = [...text.matchAll(/([+-]?(?:\d*\.)?\d+)(%|パーセント|割(?!合))/g)];
  const fractions = [...text.matchAll(/([+-]?\d+)(?:人|件)に([+-]?\d+)(?:人|件)/g)];
  if (!percentages.length && !fractions.length) return null;
  if (percentages.length + fractions.length !== 1) return { kind: "invalid" as const };
  const percent = percentages[0], fraction = fractions[0];
  const prefix = text.slice(0, (percent ?? fraction).index);
  // Never treat the tail of a malformed number (e.g. 1.2.5% or 1e5%) as the input.
  if (/[.\d+\-]$|\d[eE]$|\d,$/.test(prefix)) return { kind: "invalid" as const };
  const ratio = fraction
    ? Number(fraction[2]) * 100 / Number(fraction[1])
    : Number(percent[1]) * (percent[2] === "割" ? 10 : 1);
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 100 ||
      (fraction && (Number(fraction[1]) <= 0 || Number(fraction[2]) < 0)))
    return { kind: "invalid" as const };
  const unit = /枚|チラシ|ちらし|パンフレット|クーポン/.test(text) ? "枚"
    : /個|試食|サンプル|仕込/.test(text) ? "個"
    : /通過数|延べ|相当|試算|アンケート|回答|何件|件分|見込み/.test(text) ? "件" : undefined;
  if (!unit && !previous) return { kind: "ambiguous" as const, ratio };
  const outputUnit = unit ?? previous!.outputUnit;
  const rounding = /端数.*そのまま|丸めない/.test(text) ? "none"
    : /切り上げ/.test(text) ? "ceil"
    : unit ? (unit === "件" ? "none" : "ceil") : previous!.rounding;
  const parameters: ProportionParameters = { factor: ratio / 100, rounding, outputUnit };
  return { kind: "valid" as const, ratio, parameters };
}

export function computeProportion(base: number | null, ratio: number, parameters: ProportionParameters) {
  if (!Number.isFinite(ratio) || ratio < 0 || ratio > 100 ||
      !["ceil", "none"].includes(parameters.rounding) || !["個", "枚", "件"].includes(parameters.outputUnit))
    throw new Error("Invalid proportion");
  if (base == null || !Number.isFinite(base)) return null;
  const exact = base * ratio / 100;
  // A decimal input such as 1.1% of 1,000 must not round up from 11 to 12.
  const nearest = Math.round(exact);
  const value = Math.abs(exact - nearest) <= Math.abs(exact) * Number.EPSILON * 2 ? nearest : exact;
  return parameters.rounding === "ceil" ? Math.ceil(value) : value;
}
