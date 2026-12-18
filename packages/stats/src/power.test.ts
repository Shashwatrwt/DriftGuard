import { describe, expect, it } from 'vitest';

import { normalQuantile } from './distributions/normal.js';
import { tQuantile } from './distributions/t.js';
import { oracle } from './oracle-fixtures.js';
import { casesNeeded } from './power.js';
import { fromBinaryPairs, fromDifferences, id, run } from './test-helpers.js';

describe('casesNeeded', () => {
  it('matches the SciPy-based iteration exactly (same algorithm, scipy t.ppf)', () => {
    for (const [sigma, delta, alpha, power, want] of oracle.casesNeeded) {
      expect(casesNeeded(sigma, delta, alpha, power)).toBe(want);
    }
  });
  it('hand arithmetic: the normal approximation ((1.645 + 0.8416)·0.2/0.05)² = 98.9 is raised by the t quantile to 101', () => {
    const normalApprox = (((normalQuantile(0.95) + normalQuantile(0.8)) * 0.2) / 0.05) ** 2;
    expect(normalApprox).toBeCloseTo(98.9, 1);
    expect(casesNeeded(0.2, 0.05, 0.05, 0.8)).toBe(101);
  });
  it('is null when sigma or delta is not positive', () => {
    expect(casesNeeded(0, 0.05, 0.05, 0.8)).toBeNull();
    expect(casesNeeded(0.2, 0, 0.05, 0.8)).toBeNull();
  });
  it('grows with sigma and shrinks with delta', () => {
    expect(casesNeeded(0.3, 0.05, 0.05, 0.8) ?? 0).toBeGreaterThan(
      casesNeeded(0.2, 0.05, 0.05, 0.8) ?? 0,
    );
    expect(casesNeeded(0.2, 0.1, 0.05, 0.8) ?? 0).toBeLessThan(
      casesNeeded(0.2, 0.05, 0.05, 0.8) ?? 0,
    );
  });
});

describe('power guidance', () => {
  const r = run(fromDifferences(oracle.tInterval20.d, 0.05), { method: 'b1' });

  it('certifiable delta, minimum detectable regression and cases needed follow the stated formulas', () => {
    const n = 20;
    const shift =
      ((tQuantile(0.95, n - 1) + normalQuantile(0.8)) * oracle.tInterval20.sd) / Math.sqrt(n);
    expect(r.power.sdDiff).toBeCloseTo(oracle.tInterval20.sd, 13);
    expect(r.power.certifiableDelta).toBeCloseTo(shift, 12);
    expect(r.power.mde).toBeCloseTo(0.05 + shift, 12);
    expect(r.power.nNeeded).toBe(casesNeeded(oracle.tInterval20.sd, 0.05, 0.05, 0.8));
    expect(r.power.nNeededConservative ?? 0).toBeGreaterThan(r.power.nNeeded ?? Infinity);
    expect(r.power.targetPower).toBe(0.8);
  });
  it('change rate counts |d| > 1e-9: 3 of 5 cases changed → 0.6 (and 1e-12 noise does not count)', () => {
    const input = fromDifferences([0, 0.1, -0.1, 1e-12, 0.2], 0.05);
    const q = run(input, { method: 'b1' });
    expect(q.power.nNonzero).toBe(3);
    expect(q.power.changeRate).toBeCloseTo(0.6, 14);
  });
  it('binary, one repeat: the flip rate is the change rate and σ² = flip − Δ² (identity)', () => {
    // 12 cases: 3 improve, 2 regress, 7 unchanged. flip = 5/12, Δ = 1/12, sample variance = n/(n−1)·(flip − Δ²).
    const pairs = [
      ...Array.from({ length: 3 }, () => [0, 1] as const),
      ...Array.from({ length: 2 }, () => [1, 0] as const),
      ...Array.from({ length: 4 }, () => [1, 1] as const),
      ...Array.from({ length: 3 }, () => [0, 0] as const),
    ];
    const q = run(fromBinaryPairs(pairs), { method: 'b1' });
    const flip = 5 / 12;
    expect(q.power.changeRate).toBeCloseTo(flip, 14);
    expect(q.sdDiff ** 2).toBeCloseTo((12 / 11) * (flip - (1 / 12) ** 2), 13);
    expect(q.power.varianceSplit).toEqual({ estimable: false }); // r = 1: no within-case variance in Q5
  });
  it('zero spread: no guidance numbers (null), not NaN', () => {
    const q = run(fromDifferences(new Array<number>(30).fill(0), 0.05), { method: 'b1' });
    expect(q.power).toMatchObject({
      certifiableDelta: null,
      mde: null,
      nNeeded: null,
      nNeededConservative: null,
    });
  });
  it('continuous scores: the repeats-vs-cases split is not estimable from Q5', () => {
    expect(r.power.varianceSplit).toEqual({ estimable: false });
  });
});

describe('variance split for binary scores with repeats (hand-computed)', () => {
  const caseOf = (i: number, mb: number, mc: number, r = 3) => ({
    caseId: id(i),
    baseline: { mean: mb, nRepeats: r },
    candidate: { mean: mc, nRepeats: r },
  });

  it('within-case noise explains everything: τ̂² is clipped to 0 and the floor with infinite repeats is null', () => {
    // r = 3; d = [1/3, 1/3, 0, −1/3]; mean 1/12; squared deviations 9/144, 9/144, 1/144, 25/144 sum to 44/144,
    // so s² = (44/144)/3 = 11/108 = 0.1019. Unbiased within-case variance of a mean is m(1−m)/(r−1):
    // case 1: (1/3·2/3)/2 + (2/3·1/3)/2 = 2/9; case 2: 0 + 1/9; case 3: 0; case 4: 2/9 → average 5/36 = 0.1389 > s²  ⇒ τ̂² = 0.
    const input = {
      scale: 'binary' as const,
      delta: 0.05,
      items: [
        caseOf(0, 1 / 3, 2 / 3),
        caseOf(1, 0, 1 / 3),
        caseOf(2, 1, 1),
        caseOf(3, 2 / 3, 1 / 3),
      ],
    };
    const q = run(input, { method: 'b1' });
    expect(q.sdDiff ** 2).toBeCloseTo(11 / 108, 13);
    const split = q.power.varianceSplit;
    expect(split.estimable).toBe(true);
    if (!split.estimable) return;
    expect(split.tauSq).toBe(0);
    expect(split.withinSq).toBeCloseTo(11 / 108, 13);
    expect(split.meanRepeats).toBe(3);
    expect(split.nNeededByRepeats.find((x) => x.repeats === Infinity)?.nNeeded).toBeNull();
    const byR = split.nNeededByRepeats
      .filter((x) => Number.isFinite(x.repeats))
      .map((x) => x.nNeeded ?? 0);
    expect(byR).toEqual([...byR].sort((a, b) => b - a)); // more repeats never need more cases
  });
  it('between-case spread only: every case is all-or-nothing, so within-case variance is 0 and τ̂² = s² = 4/3', () => {
    const input = {
      scale: 'binary' as const,
      delta: 0.05,
      items: [caseOf(0, 0, 1), caseOf(1, 0, 1), caseOf(2, 1, 0), caseOf(3, 1, 0)],
    };
    const split = run(input, { method: 'b1' }).power.varianceSplit;
    expect(split.estimable).toBe(true);
    if (!split.estimable) return;
    expect(split.tauSq).toBeCloseTo(4 / 3, 13);
    expect(split.withinSq).toBeCloseTo(0, 13);
    const sizes = split.nNeededByRepeats.map((x) => x.nNeeded);
    expect(new Set(sizes).size).toBe(1); // repeats cannot help when all the spread is between cases
  });
});
