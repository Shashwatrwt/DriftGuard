import { normalCdf, normalQuantile } from '../distributions/normal.js';
import { stateFromHex } from '../rng.js';
import { mean, sampleSd, sum } from './paired-t.js';

export const DEFAULT_B = 4000;

/**
 * Bootstrap distribution of the mean of `d` over `B` resamples of the cases (with replacement), drawn from a
 * xoshiro128** stream seeded from `seedHex`. The generator is inlined (identical to `Xoshiro128`, tested) because
 * this loop runs n·B times. Memory is O(n + B): indices are never stored.
 */
export function bootstrapMeans(d: Float64Array, B: number, seedHex: string): Float64Array {
  const n = d.length;
  const out = new Float64Array(B);
  const state = stateFromHex(seedHex);
  let s0 = state[0] | 0;
  let s1 = state[1] | 0;
  let s2 = state[2] | 0;
  let s3 = state[3] | 0;
  const limit = 4294967296 - (4294967296 % n);
  for (let b = 0; b < B; b++) {
    let total = 0;
    for (let k = 0; k < n; k++) {
      let x: number;
      do {
        let r = Math.imul(s1, 5);
        r = (r << 7) | (r >>> 25);
        x = Math.imul(r, 9) >>> 0;
        const t = s1 << 9;
        s2 ^= s0;
        s3 ^= s1;
        s1 ^= s2;
        s0 ^= s3;
        s2 ^= t;
        s3 = (s3 << 11) | (s3 >>> 21);
      } while (x >= limit);
      total += d[x % n] ?? 0;
    }
    out[b] = total / n;
  }
  return out;
}

/** Type-7 quantile of an ascending-sorted array (linear interpolation of order statistics, h = (B−1)p). */
export function quantileType7(sorted: Float64Array, p: number): number {
  const last = sorted.length - 1;
  if (p <= 0) return sorted[0] ?? 0;
  if (p >= 1) return sorted[last] ?? 0;
  const h = last * p;
  const j = Math.floor(h);
  const g = h - j;
  const a = sorted[j] ?? 0;
  const b = sorted[Math.min(j + 1, last)] ?? a;
  return g === 0 ? a : a + g * (b - a);
}

/** Inverse of `quantileType7`: the probability p with Q(p) = x, or null when x is outside the sample range. */
export function cdfType7(sorted: Float64Array, x: number): number | null {
  const last = sorted.length - 1;
  if (last < 1) return null;
  if (x < (sorted[0] ?? 0) || x > (sorted[last] ?? 0)) return null;
  // first index with sorted[idx] > x
  let lo = 0;
  let hi = sorted.length;
  while (lo < hi) {
    const mid = (lo + hi) >>> 1;
    if ((sorted[mid] ?? 0) <= x) lo = mid + 1;
    else hi = mid;
  }
  const j = Math.min(lo - 1, last - 1);
  const a = sorted[j] ?? 0;
  const b = sorted[j + 1] ?? a;
  const g = b === a ? 1 : (x - a) / (b - a);
  return (j + g) / last;
}

export interface BcaFit {
  estimate: number;
  sd: number;
  B: number;
  z0: number;
  /** Jackknife acceleration. */
  a: number;
  sorted: Float64Array;
  lo: number;
  hi: number;
  /** null when the interval is usable; otherwise why not (z0 infinite, non-monotone level map). */
  unstableReason: string | null;
}

/** BCa level map: the percentile level used for nominal level Φ(z). Null when the map is not monotone here. */
function levelMap(z: number, z0: number, a: number): number | null {
  const denom = 1 - a * (z0 + z);
  if (!(denom > 0)) return null;
  return normalCdf(z0 + (z0 + z) / denom);
}

/** Jackknife acceleration a = Σ(θ̄ − θ_(−i))³ / (6·(Σ(θ̄ − θ_(−i))²)^{3/2}); 0 when the denominator is 0. */
function acceleration(d: Float64Array): number {
  const n = d.length;
  const total = sum(d);
  const jack = new Float64Array(n);
  for (let i = 0; i < n; i++) jack[i] = (total - (d[i] ?? 0)) / (n - 1);
  const jbar = mean(jack);
  const cubes = new Float64Array(n);
  const squares = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const dev = jbar - (jack[i] ?? 0);
    cubes[i] = dev * dev * dev;
    squares[i] = dev * dev;
  }
  const denom = 6 * Math.pow(sum(squares), 1.5);
  return denom === 0 ? 0 : sum(cubes) / denom;
}

/**
 * M1: the BCa bootstrap interval (Efron 1987) for the mean of the case differences, a 1 − 2·alpha interval.
 * z0 uses mid-ranks for ties (the differences contain many exact zeros); endpoints are type-7 quantiles, which
 * are symmetric under d → −d, so swapping baseline and candidate mirrors the interval.
 */
export function bcaFit(d: Float64Array, B: number, seedHex: string, alpha: number): BcaFit {
  const n = d.length;
  if (n < 2) throw new RangeError('bcaFit: need at least 2 cases');
  const estimate = mean(d);
  const sd = sampleSd(d, estimate);
  const sorted = bootstrapMeans(d, B, seedHex);
  let less = 0;
  let equal = 0;
  for (let i = 0; i < B; i++) {
    const v = sorted[i] ?? 0;
    if (v < estimate) less++;
    else if (v === estimate) equal++;
  }
  sorted.sort();
  const proportion = (less + 0.5 * equal) / B;
  const fit: BcaFit = {
    estimate,
    sd,
    B,
    z0: 0,
    a: 0,
    sorted,
    lo: estimate,
    hi: estimate,
    unstableReason: null,
  };
  if (!(proportion > 0 && proportion < 1)) {
    fit.unstableReason = 'z0_not_finite';
    return fit;
  }
  fit.z0 = normalQuantile(proportion);
  fit.a = acceleration(d);
  const zLow = normalQuantile(alpha);
  const zHigh = normalQuantile(1 - alpha);
  const levelLow = levelMap(zLow, fit.z0, fit.a);
  const levelHigh = levelMap(zHigh, fit.z0, fit.a);
  if (levelLow === null || levelHigh === null) {
    fit.unstableReason = 'level_map_not_monotone';
    return fit;
  }
  fit.lo = quantileType7(sorted, levelLow);
  fit.hi = quantileType7(sorted, levelHigh);
  return fit;
}

/** The BCa upper limit at one-sided level `alpha` (nominal level 1 − alpha); null when unstable. Used by Bonferroni. */
export function bcaUpperLimit(fit: BcaFit, alpha: number): number | null {
  if (fit.unstableReason !== null) return null;
  const level = levelMap(normalQuantile(1 - alpha), fit.z0, fit.a);
  return level === null ? null : quantileType7(fit.sorted, level);
}

export interface BcaPValue {
  p: number | null;
  unstableReason: string | null;
}

/**
 * One-sided p-value for H0_fail (Delta ≥ −delta) by inverting the BCa level map at q = G(−delta), G the bootstrap
 * CDF consistent with the type-7 quantile (spec §9). `w = Φ⁻¹(q) − z0`, `z = w/(1 + a·w) − z0`, `p = 1 − Φ(z)`.
 * Unstable (null) when z0 is not finite, 1 + a·w ≤ 0, q is outside [1/(B+1), B/(B+1)], or the forward map does not
 * reproduce q to 1e-9.
 */
export function bcaPFail(fit: BcaFit, delta: number): BcaPValue {
  if (fit.unstableReason !== null) return { p: null, unstableReason: fit.unstableReason };
  const q = cdfType7(fit.sorted, -delta);
  if (q === null || q < 1 / (fit.B + 1) || q > fit.B / (fit.B + 1)) {
    return { p: null, unstableReason: 'margin_outside_resample_range' };
  }
  const w = normalQuantile(q) - fit.z0;
  const denom = 1 + fit.a * w;
  if (!(denom > 0)) return { p: null, unstableReason: 'inversion_not_monotone' };
  const z = w / denom - fit.z0;
  const roundTrip = levelMap(z, fit.z0, fit.a);
  if (roundTrip === null || Math.abs(roundTrip - q) > 1e-9) {
    return { p: null, unstableReason: 'round_trip_failed' };
  }
  return { p: 1 - normalCdf(z), unstableReason: null };
}
