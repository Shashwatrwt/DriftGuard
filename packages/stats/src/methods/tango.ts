import { normalCdf, normalQuantile } from '../distributions/normal.js';
import { sampleSd, mean } from './paired-t.js';
import type { IntervalFit } from './paired-t.js';

/**
 * M2a: the Tango (1998) score method for the difference of two paired proportions, Class A input only
 * (every case difference is −1, 0 or +1). With b = #(candidate 1, baseline 0) and c = #(candidate 0, baseline 1),
 * the score statistic at a hypothesised difference θ is
 *
 *   T(θ) = (b − c − nθ) / √(n · (2q̃ + |θ| − θ²)),
 *
 * where q̃ is the restricted maximum-likelihood estimate of the smaller discordant-cell probability under
 * H0: p(10) − p(01) = θ. For θ ≥ 0, q̃ is the positive root of  2n·q² − [(b + c) + θ(b − c − 2n)]·q − c·θ(1 − θ) = 0
 * (derived from the multinomial likelihood; checked against a numerical restricted MLE in the tests); for θ < 0 the
 * roles of b and c are swapped. The confidence limits solve T(θ) = ±z, found by bisection (fixed iteration count,
 * hence deterministic). The formulas are derived here from the likelihood, not copied from the paper.
 */
export function restrictedQ(b: number, c: number, n: number, theta: number): number {
  if (theta < 0) return restrictedQ(c, b, n, -theta);
  const quad = 2 * n;
  const lin = -(b + c + theta * (b - c - 2 * n));
  const con = -c * theta * (1 - theta);
  const disc = Math.max(0, lin * lin - 4 * quad * con);
  return Math.max(0, (-lin + Math.sqrt(disc)) / (2 * quad));
}

/** The score statistic T(θ). Returns ±Infinity when the variance is 0 but the numerator is not, 0 for 0/0. */
export function tangoScore(b: number, c: number, n: number, theta: number): number {
  const numerator = b - c - n * theta;
  const variance = n * (2 * restrictedQ(b, c, n, theta) + Math.abs(theta) - theta * theta);
  if (!(variance > 1e-300)) return numerator === 0 ? 0 : numerator > 0 ? Infinity : -Infinity;
  return numerator / Math.sqrt(variance);
}

/** Smallest θ in [lowBound, highBound] at which the decreasing function g crosses 0, by 100 bisection steps. */
function bisectDecreasing(
  g: (theta: number) => number,
  lowBound: number,
  highBound: number,
): number {
  let lo = lowBound;
  let hi = highBound;
  for (let i = 0; i < 100; i++) {
    const mid = 0.5 * (lo + hi);
    if (g(mid) > 0) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export function tangoFit(d: Float64Array, delta: number, alpha: number): IntervalFit {
  const n = d.length;
  if (n < 2) throw new RangeError('tangoFit: need at least 2 cases');
  let b = 0;
  let c = 0;
  for (let i = 0; i < n; i++) {
    const v = d[i] ?? 0;
    if (v === 1) b++;
    else if (v === -1) c++;
    else if (v !== 0) throw new RangeError('tangoFit: Class A differences must be −1, 0 or +1');
  }
  const estimate = (b - c) / n;
  const z = normalQuantile(1 - alpha);
  const lo =
    tangoScore(b, c, n, -1) <= z
      ? -1
      : bisectDecreasing((t) => tangoScore(b, c, n, t) - z, -1, estimate);
  const hi =
    tangoScore(b, c, n, 1) >= -z
      ? 1
      : bisectDecreasing((t) => tangoScore(b, c, n, t) + z, estimate, 1);
  const stat = tangoScore(b, c, n, -delta);
  const pFail = Number.isFinite(stat) ? normalCdf(stat) : stat > 0 ? 1 : 0;
  return { estimate, sd: sampleSd(d, mean(d)), lo, hi, pFail, pPass: 1 - pFail };
}
