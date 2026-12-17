import { tCdf, tQuantile } from '../distributions/t.js';

export interface IntervalFit {
  estimate: number;
  sd: number;
  lo: number;
  hi: number;
  /** P-value of H0_fail (Delta ≥ −delta): small means "regression beyond delta". */
  pFail: number;
  /** P-value of H0_pass (Delta ≤ −delta). */
  pPass: number;
}

/** Neumaier compensated sum, in array order (deterministic). */
export function sum(values: Float64Array): number {
  let s = 0;
  let c = 0;
  for (const v of values) {
    const t = s + v;
    c += Math.abs(s) >= Math.abs(v) ? s - t + v : v - t + s;
    s = t;
  }
  return s + c;
}

export function mean(values: Float64Array): number {
  return sum(values) / values.length;
}

/** Sample standard deviation (n − 1), two-pass. Needs n ≥ 2. */
export function sampleSd(values: Float64Array, m: number = mean(values)): number {
  const dev = new Float64Array(values.length);
  for (let i = 0; i < values.length; i++) dev[i] = ((values[i] ?? 0) - m) ** 2;
  return Math.sqrt(sum(dev) / (values.length - 1));
}

/**
 * B1: the paired t-interval on the case-level differences, `mean ± t_{1−alpha, n−1}·sd/√n` (a 1 − 2·alpha interval),
 * with the one-sided p-values for the two non-inferiority hypotheses. Needs n ≥ 2.
 */
export function pairedT(d: Float64Array, delta: number, alpha: number): IntervalFit {
  const n = d.length;
  if (n < 2) throw new RangeError('pairedT: need at least 2 cases');
  const estimate = mean(d);
  const sd = sampleSd(d, estimate);
  const se = sd / Math.sqrt(n);
  const t = tQuantile(1 - alpha, n - 1);
  const lo = estimate - t * se;
  const hi = estimate + t * se;
  // Statistic for the margin: T = (estimate + delta) / se. pFail = P(T_{n−1} ≤ T); pPass = P(T_{n−1} ≥ T).
  const stat =
    se === 0
      ? estimate + delta > 0
        ? Infinity
        : estimate + delta < 0
          ? -Infinity
          : 0
      : (estimate + delta) / se;
  const pFail = Number.isFinite(stat) ? tCdf(stat, n - 1) : stat > 0 ? 1 : 0;
  return { estimate, sd, lo, hi, pFail, pPass: 1 - pFail };
}
