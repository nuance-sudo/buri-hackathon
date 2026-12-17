const LAMBDA = 0.01;

export function fitRidge(
  samples: readonly { x: number[]; y: number }[],
): (x: number[]) => number {
  const n = samples.length;
  if (n === 0) throw new Error("fitRidge: empty training set");
  const p = samples[0].x.length;
  for (const s of samples) {
    if (s.x.length !== p) throw new Error("fitRidge: inconsistent dimensions");
    if (!Number.isFinite(s.y) || s.x.some((v) => !Number.isFinite(v))) {
      throw new Error("fitRidge: non-finite value");
    }
  }

  const mean = new Array<number>(p).fill(0);
  let yMean = 0;
  for (const s of samples) {
    yMean += s.y / n;
    for (let j = 0; j < p; j++) mean[j] += s.x[j] / n;
  }
  const scale = new Array<number>(p).fill(0);
  for (const s of samples) {
    for (let j = 0; j < p; j++) scale[j] += (s.x[j] - mean[j]) ** 2 / n;
  }
  for (let j = 0; j < p; j++) {
    const sd = Math.sqrt(scale[j]);
    scale[j] = sd > 1e-12 ? sd : Infinity; // constant column -> z = 0
  }

  // Normal equations on centered data: (Z'Z/n + λI) w = Z'(y - ȳ)/n
  const a: number[][] = Array.from({ length: p }, () => new Array<number>(p).fill(0));
  const b = new Array<number>(p).fill(0);
  const z = new Array<number>(p);
  for (const s of samples) {
    for (let j = 0; j < p; j++) z[j] = (s.x[j] - mean[j]) / scale[j];
    const r = s.y - yMean;
    for (let j = 0; j < p; j++) {
      b[j] += (z[j] * r) / n;
      for (let k = 0; k <= j; k++) a[j][k] += (z[j] * z[k]) / n;
    }
  }
  for (let j = 0; j < p; j++) a[j][j] += LAMBDA;

  // Cholesky: A = L L'
  for (let j = 0; j < p; j++) {
    for (let k = 0; k <= j; k++) {
      let sum = a[j][k];
      for (let m = 0; m < k; m++) sum -= a[j][m] * a[k][m];
      a[j][k] = j === k ? Math.sqrt(sum) : sum / a[k][k];
    }
  }
  const w = new Array<number>(p);
  for (let j = 0; j < p; j++) {
    let sum = b[j];
    for (let m = 0; m < j; m++) sum -= a[j][m] * w[m];
    w[j] = sum / a[j][j];
  }
  for (let j = p - 1; j >= 0; j--) {
    let sum = w[j];
    for (let m = j + 1; m < p; m++) sum -= a[m][j] * w[m];
    w[j] = sum / a[j][j];
  }

  return (x: number[]): number => {
    if (x.length !== p) throw new Error("fitRidge: prediction dimension mismatch");
    let y = yMean;
    for (let j = 0; j < p; j++) y += (w[j] * (x[j] - mean[j])) / scale[j];
    return Math.max(0, y);
  };
}
