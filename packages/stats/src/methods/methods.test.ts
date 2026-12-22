import { describe, expect, it } from 'vitest';

import { oracle } from '../oracle-fixtures.js';
import { tQuantile } from '../distributions/t.js';
import { normalQuantile } from '../distributions/normal.js';
import {
  bcaFit,
  bcaPFail,
  bcaUpperLimit,
  bootstrapMeans,
  cdfType7,
  quantileType7,
} from './bootstrap-bca.js';
import { mean, pairedT, sampleSd, sum } from './paired-t.js';
import { signFlip } from './sign-flip.js';
import { restrictedQ, tangoFit, tangoScore } from './tango.js';

const f64 = (xs: readonly number[]): Float64Array => Float64Array.from(xs);
const SEED = 'a1b2c3d4'.repeat(8);

describe('B1: paired t-interval', () => {
  it('hand-computed n = 5 fixture', () => {
    // d = [0.1, −0.2, 0, 0.3, −0.1]: mean 0.02; deviations 0.08, −0.22, −0.02, 0.28, −0.12; squares sum to
    // 0.0064 + 0.0484 + 0.0004 + 0.0784 + 0.0144 = 0.148; variance 0.148/4 = 0.037; se = √0.037/√5.
    // t(0.95, 4) = 2.1318 (Student t table). lo = 0.02 − 2.1318·0.086023 = −0.16339, hi = 0.20339.
    const fit = pairedT(f64([0.1, -0.2, 0, 0.3, -0.1]), 0.05, 0.05);
    expect(fit.estimate).toBeCloseTo(0.02, 14);
    expect(fit.sd).toBeCloseTo(Math.sqrt(0.037), 14);
    expect(fit.lo).toBeCloseTo(-0.16339, 4);
    expect(fit.hi).toBeCloseTo(0.20339, 4);
  });
  it('matches SciPy (n = 5 and n = 20, including ttest_1samp CI and the p-value)', () => {
    for (const fx of [oracle.tInterval5, oracle.tInterval20]) {
      const fit = pairedT(f64(fx.d), fx.delta, 0.05);
      expect(fit.estimate).toBeCloseTo(fx.mean, 13);
      expect(fit.sd).toBeCloseTo(fx.sd, 13);
      expect(fit.lo).toBeCloseTo(fx.lo, 12);
      expect(fit.hi).toBeCloseTo(fx.hi, 12);
      expect(fit.pFail).toBeCloseTo(fx.pFail, 12);
      expect(fit.pFail + fit.pPass).toBeCloseTo(1, 15);
    }
  });
  it('p-value and interval agree: pFail < alpha  ⇔  hi < −delta', () => {
    const d = f64([-0.3, -0.2, -0.25, -0.1, -0.35, -0.2, -0.15, -0.3]);
    for (const delta of [0.01, 0.05, 0.1, 0.15, 0.2, 0.3]) {
      const fit = pairedT(d, delta, 0.05);
      expect(fit.pFail < 0.05).toBe(fit.hi < -delta);
      expect(fit.pPass < 0.05).toBe(fit.lo > -delta);
    }
  });
  it('swapping sides negates the interval exactly', () => {
    const d = f64(oracle.tInterval20.d);
    const neg = d.map((v) => -v);
    const a = pairedT(d, 0.05, 0.05);
    const b = pairedT(neg, 0.05, 0.05);
    expect(b.lo).toBe(-a.hi);
    expect(b.hi).toBe(-a.lo);
    expect(b.sd).toBe(a.sd);
  });
  it('needs at least two cases; zero spread gives a zero-width interval', () => {
    expect(() => pairedT(f64([0.1]), 0.05, 0.05)).toThrow(RangeError);
    const fit = pairedT(f64([0.02, 0.02, 0.02]), 0.05, 0.05);
    expect([fit.lo, fit.hi]).toEqual([0.02, 0.02]);
    expect(fit.pFail).toBe(1);
  });
  it('compensated sum is accurate where naive summation is not', () => {
    const xs = new Float64Array(1001);
    xs[0] = 1e16;
    for (let i = 1; i < 1001; i++) xs[i] = 1;
    expect(sum(xs)).toBe(1e16 + 1000);
    expect(mean(f64([1, 2, 3, 4]))).toBe(2.5);
    expect(sampleSd(f64([1, 2, 3, 4]))).toBeCloseTo(Math.sqrt(5 / 3), 14);
  });
});

describe('quantile helpers (type 7)', () => {
  it('hand-computed: sorted [0, 1, 2, 3, 10], h = 4p', () => {
    const s = f64([0, 1, 2, 3, 10]);
    expect(quantileType7(s, 0.3)).toBeCloseTo(1.2, 14); // h = 1.2 → 1 + 0.2·(2 − 1)
    expect(quantileType7(s, 0.5)).toBe(2);
    expect(quantileType7(s, 0.9)).toBeCloseTo(3 + 0.6 * 7, 14);
    expect(quantileType7(s, 0)).toBe(0);
    expect(quantileType7(s, 1)).toBe(10);
  });
  it('cdfType7 inverts it, and is null outside the sample range', () => {
    const s = f64([0, 1, 2, 3, 10]);
    for (const p of [0.05, 0.3, 0.5, 0.77, 0.95])
      expect(cdfType7(s, quantileType7(s, p))).toBeCloseTo(p, 12);
    expect(cdfType7(s, -0.1)).toBeNull();
    expect(cdfType7(s, 10.5)).toBeNull();
  });
});

describe('M1: BCa bootstrap', () => {
  const skew = f64(oracle.bcaSkew.d);
  const fit = bcaFit(skew, 400_000, SEED, 0.05);

  it('jackknife acceleration equals the NumPy value (deterministic, no resampling involved)', () => {
    expect(fit.a).toBeCloseTo(oracle.bcaSkew.a, 12);
  });
  it('z0 and the endpoints agree with an independent NumPy implementation (B = 2e6) and scipy.stats.bootstrap', () => {
    const se = oracle.bcaSkew.se;
    expect(Math.abs(fit.z0 - oracle.bcaSkew.z0)).toBeLessThan(0.01);
    expect(Math.abs(fit.lo - oracle.bcaSkew.lo)).toBeLessThan(0.03 * se);
    expect(Math.abs(fit.hi - oracle.bcaSkew.hi)).toBeLessThan(0.03 * se);
    expect(Math.abs(fit.lo - oracle.bcaSkew.scipyLo)).toBeLessThan(0.05 * se);
    expect(Math.abs(fit.hi - oracle.bcaSkew.scipyHi)).toBeLessThan(0.05 * se);
  });
  /**
   * Explicit per-test timeout (not the 5 s default, and no global change). CPU-bound: one 400,000-resample BCa fit,
   * about 0.13 s alone. Same rule as the other explicit timeouts: T = ceil(2 x worst duration seen under load) to a
   * whole second = ceil(2 x 4.117 s) = 9 s. It rests on TWO observations, not a distribution: 4117 ms in a local
   * parallel `pnpm test` in the slow state (global-setup-full-run4.txt; 82% of the old 5 s limit, about 32x the alone
   * time) and 2647 ms on GitHub CI (user-reported, not machine-recorded). The slow state itself is unexplained.
   * Evidence: docs/results/stats-timeout-baseline.txt.
   */
  const MID_RANK_TIMEOUT_MS = 9_000;

  it(
    'uses mid-rank ties for z0 (many exact zeros): matches the mid-rank NumPy value, not the strict-rank one',
    () => {
      const ties = f64(oracle.bcaTies.d);
      const t = bcaFit(ties, 400_000, SEED, 0.05);
      expect(Math.abs(t.z0 - oracle.bcaTies.z0)).toBeLessThan(0.01);
      expect(Math.abs(t.z0 - oracle.bcaTies.z0StrictRank)).toBeGreaterThan(0.05);
      expect(t.a).toBeCloseTo(oracle.bcaTies.a, 12);
      expect(Math.abs(t.lo - oracle.bcaTies.lo)).toBeLessThan(0.05 * oracle.bcaTies.se);
      expect(Math.abs(t.hi - oracle.bcaTies.hi)).toBeLessThan(0.05 * oracle.bcaTies.se);
    },
    MID_RANK_TIMEOUT_MS,
  );
  it('is a pure function of (data, B, seed)', () => {
    const a = bcaFit(skew, 2000, SEED, 0.05);
    const b = bcaFit(skew, 2000, SEED, 0.05);
    expect([a.lo, a.hi, a.z0, a.a]).toEqual([b.lo, b.hi, b.z0, b.a]);
    const other = bcaFit(skew, 2000, 'f0'.repeat(32), 0.05);
    expect(other.lo).not.toBe(a.lo);
  });
  it('swapping sides mirrors the interval, z0 and a (same seed)', () => {
    const neg = skew.map((v) => -v);
    const m = bcaFit(neg, 4000, SEED, 0.05);
    const p = bcaFit(skew, 4000, SEED, 0.05);
    expect(m.lo).toBeCloseTo(-p.hi, 12);
    expect(m.hi).toBeCloseTo(-p.lo, 12);
    expect(m.z0).toBeCloseTo(-p.z0, 12);
    expect(m.a).toBeCloseTo(-p.a, 12);
  });
  it('bootstrap means are unbiased for the mean of d and use O(B) memory', () => {
    const means = bootstrapMeans(skew, 20_000, SEED);
    expect(means.length).toBe(20_000);
    expect(Math.abs(mean(means) - mean(skew))).toBeLessThan(0.02 * oracle.bcaSkew.se * 5);
  });
  it('flags an unusable interval (z0 not finite) instead of returning one', () => {
    // With a single resample (B = 1) the proportion below the estimate is 0 or 1 unless that resample's mean equals the
    // estimate exactly (then mid-ranks give 0.5). The stream is seeded, so the expectation is computed, not guessed.
    const d = f64([0, 0, 10]);
    const onlyMean = bootstrapMeans(d, 1, SEED)[0];
    const f = bcaFit(d, 1, SEED, 0.05);
    expect(f.unstableReason === null).toBe(onlyMean === mean(d));
    if (f.unstableReason !== null) expect(f.unstableReason).toBe('z0_not_finite');
  });
  it('all-equal differences: proportion 0.5 by mid-ranks, a zero-width interval (the engine maps it to R-DEG)', () => {
    const f = bcaFit(f64([0, 0, 0, 0]), 100, SEED, 0.05);
    expect(f.unstableReason).toBeNull();
    expect([f.z0, f.lo, f.hi]).toEqual([0, 0, 0]);
  });
  it('p-value inversion: p < alpha  ⇔  upper limit < −delta, and the limit at level p equals −delta', () => {
    const regress = f64(oracle.bcaSkew.d.map((v) => v - 0.9));
    const f = bcaFit(regress, 4000, SEED, 0.05);
    for (const delta of [0.5, 0.7, 0.8, 0.9, 1.0, 1.2, 1.5]) {
      const r = bcaPFail(f, delta);
      if (r.p === null) continue;
      expect(r.p < 0.05).toBe(f.hi < -delta);
      const back = bcaUpperLimit(f, r.p);
      expect(back).not.toBeNull();
      expect(Math.abs((back ?? 0) + delta)).toBeLessThan(1e-6 * (1 + delta));
    }
  });
  it('reports instability when the margin lies outside the resampled range', () => {
    const f = bcaFit(f64(oracle.bcaSkew.d.map((v) => v - 3)), 4000, SEED, 0.05);
    expect(bcaPFail(f, 0.05)).toEqual({ p: null, unstableReason: 'margin_outside_resample_range' });
  });
  it('Bonferroni limit at a smaller one-sided level is higher (more conservative)', () => {
    const f = bcaFit(skew, 4000, SEED, 0.05);
    expect(bcaUpperLimit(f, 0.01) ?? 0).toBeGreaterThan(bcaUpperLimit(f, 0.05) ?? 0);
    expect(bcaUpperLimit(f, 0.05)).toBeCloseTo(f.hi, 12);
  });
  it('needs two cases', () => {
    expect(() => bcaFit(f64([1]), 100, SEED, 0.05)).toThrow(RangeError);
  });
});

describe('M2a: Tango score method', () => {
  it('restricted MLE variance and score match a NUMERICAL restricted maximum-likelihood fit (SciPy)', () => {
    for (const [b, c, n, theta, stat, , variance] of oracle.tangoScore) {
      const got = tangoScore(b, c, n, theta);
      expect(Math.abs(got - stat)).toBeLessThan(2e-6 * Math.max(1, Math.abs(stat)));
      const q = restrictedQ(b, c, n, theta);
      expect(Math.abs(2 * q + Math.abs(theta) - theta * theta - variance)).toBeLessThan(2e-7);
    }
  });
  it('confidence limits agree with the numerically solved limits', () => {
    for (const [b, c, n, lo, hi, statAtMargin] of oracle.tangoLimits) {
      const d = new Float64Array(n);
      for (let i = 0; i < b; i++) d[i] = 1;
      for (let i = 0; i < c; i++) d[b + i] = -1;
      const fit = tangoFit(d, 0.05, 0.05);
      expect(Math.abs(fit.lo - lo)).toBeLessThan(5e-6);
      expect(Math.abs(fit.hi - hi)).toBeLessThan(5e-6);
      expect(Math.abs(tangoScore(b, c, n, -0.05) - statAtMargin)).toBeLessThan(2e-6);
    }
  });
  it('hand-computed θ = 0 case: q̃ = (b + c)/(2n) and T = (b − c)/√(b + c)', () => {
    // b = 12, c = 5, n = 60: q̃ = 17/120; T(0) = 7/√17.
    expect(restrictedQ(12, 5, 60, 0)).toBeCloseTo(17 / 120, 14);
    expect(tangoScore(12, 5, 60, 0)).toBeCloseTo(7 / Math.sqrt(17), 12); // McNemar's statistic: Tango contains it
  });
  it('swapping sides mirrors the interval', () => {
    const d = f64([1, 1, 1, -1, 0, 0, 0, 0, 1, -1, 0, 0]);
    const a = tangoFit(d, 0.05, 0.05);
    const m = tangoFit(
      d.map((v) => -v),
      0.05,
      0.05,
    );
    expect(m.lo).toBeCloseTo(-a.hi, 9);
    expect(m.hi).toBeCloseTo(-a.lo, 9);
  });
  it('p-value and interval agree, limits stay inside [−1, 1]', () => {
    const d = new Float64Array(40);
    d.fill(-1, 0, 12);
    d.fill(1, 12, 14);
    for (const delta of [0.02, 0.05, 0.1, 0.2, 0.3]) {
      const fit = tangoFit(d, delta, 0.05);
      expect(fit.pFail < 0.05).toBe(fit.hi < -delta);
      expect(fit.lo).toBeGreaterThanOrEqual(-1);
      expect(fit.hi).toBeLessThanOrEqual(1);
    }
  });
  it('rejects non-ternary differences', () => {
    expect(() => tangoFit(f64([0.5, 0, 1]), 0.05, 0.05)).toThrow(RangeError);
  });
});

describe('M2b: sign-flip', () => {
  it('exact, hand-computed: d = [0.1, 0.2, 0.3], delta 0 → only the all-positive pattern reaches the observed sum', () => {
    const up = signFlip(f64([0.1, 0.2, 0.3]), 0, SEED, 100);
    expect(up).toMatchObject({ pPass: 1 / 8, pFail: 1, exact: true, patterns: 8 });
    const down = signFlip(f64([-0.1, -0.2, -0.3]), 0, SEED, 100);
    expect(down).toMatchObject({ pPass: 1, pFail: 1 / 8 });
  });
  it('Monte Carlo is a pure function of the seed', () => {
    const d = f64(oracle.tInterval20.d);
    expect(signFlip(d, 0.05, SEED, 500)).toEqual(signFlip(d, 0.05, SEED, 500));
  });
  it('documents the flaw: all-zero differences "pass" with p ≈ 2^−n although nothing was observed', () => {
    const r = signFlip(new Float64Array(40), 0.05, SEED, 2000);
    expect(r.pPass).toBeLessThan(0.01);
  });
});

describe('numerical sanity of the helpers used by every method', () => {
  it('t and normal quantiles used for a 90% interval', () => {
    expect(tQuantile(0.95, 19)).toBeCloseTo(1.7291, 4);
    expect(normalQuantile(0.95)).toBeCloseTo(1.6448536269514722, 12);
  });
});
