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
 * Hard bound on the memo, in entries (about 1 MB at roughly 108 bytes an entry). The keys that occur are (p, df):
 * p is 1 − alpha (one or two values in use), integer df is n − 1 ≤ MAX_CASES − 1 (one value per suite size in
 * practice), and `casesNeeded` iterates a fixed point on a real-valued df, which makes at most 7 calls × 60
 * iterations = 420 keys per analysis (14 to 50 new keys measured). The keys of one analysis repeat within that
 * analysis (B1 and BCa of the same data, the guidance calls that converge to the same n) and, for discrete-valued
 * data, across nearby analyses. So the working set is a few hundred keys; 8192 is about 20 times the worst case
 * for one analysis and keeps most cross-analysis repeats (4096 measured about 10 to 15% slower per replicate, 8192
 * about 5%). When the memo is full it is emptied (a miss only recomputes a deterministic value, so no output can
 * change). Without the bound the memo grew by about 1.5 to 4 KB per analysis, for ever (it ran the full
 * simulation out of memory).
 */
export const T_QUANTILE_MEMO_MAX = 8192;

/** Test hook (exported through internal.ts only): current number of memoised quantiles. */
export function tQuantileMemoSize(): number {
  return quantileMemo.size;
}

/**
 * Student t quantile for 0 < p < 1, by bisection on the survival function (fixed iteration count, so the result
 * is a deterministic function of (p, df)). Memoised in a bounded cache (`T_QUANTILE_MEMO_MAX`): the engine asks for
 * the same (p, df) pairs repeatedly within one analysis, and a call costs about 33 µs uncached against 0.16 µs cached.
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
  if (quantileMemo.size >= T_QUANTILE_MEMO_MAX) quantileMemo.clear();
  quantileMemo.set(key, result);
  return result;
}
