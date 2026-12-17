import { betaIncomplete } from './special.js';

/** One-sided tail probability P(T > x) for x ≥ 0 and df degrees of freedom. */
function upperTailNonNegative(x: number, df: number): number {
  return 0.5 * betaIncomplete(df / 2, 0.5, df / (df + x * x));
}

/** Student t CDF. */
export function tCdf(t: number, df: number): number {
  if (!(df > 0)) throw new RangeError('tCdf: df must be positive');
  if (t === 0) return 0.5;
  const tail = upperTailNonNegative(Math.abs(t), df);
  return t > 0 ? 1 - tail : tail;
}

/** Student t survival function P(T > t), accurate in the upper tail. */
export function tSurvival(t: number, df: number): number {
  if (!(df > 0)) throw new RangeError('tSurvival: df must be positive');
  if (t === 0) return 0.5;
  const tail = upperTailNonNegative(Math.abs(t), df);
  return t > 0 ? tail : 1 - tail;
}

const quantileMemo = new Map<string, number>();

/**
 * Student t quantile for 0 < p < 1, by bisection on the survival function (fixed iteration count, so the result
 * is a deterministic function of (p, df)). Memoised: the engine asks for the same (p, df) pairs repeatedly.
 */
export function tQuantile(p: number, df: number): number {
  if (!(df > 0)) throw new RangeError('tQuantile: df must be positive');
  if (Number.isNaN(p) || p <= 0 || p >= 1) throw new RangeError('tQuantile: p must be in (0, 1)');
  if (p === 0.5) return 0;
  if (p < 0.5) return -tQuantile(1 - p, df);
  const key = `${String(p)}|${String(df)}`;
  const memo = quantileMemo.get(key);
  if (memo !== undefined) return memo;
  const upper = 1 - p;
  let lo = 0;
  let hi = 1;
  while (upperTailNonNegative(hi, df) > upper) {
    lo = hi;
    hi *= 2;
    if (hi > 1e300) break;
  }
  for (let i = 0; i < 200; i++) {
    const mid = 0.5 * (lo + hi);
    if (upperTailNonNegative(mid, df) > upper) lo = mid;
    else hi = mid;
  }
  const result = 0.5 * (lo + hi);
  quantileMemo.set(key, result);
  return result;
}
