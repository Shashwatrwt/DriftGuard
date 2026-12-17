import { describe, expect, it } from 'vitest';

import { oracle } from '../oracle-fixtures.js';
import { normalCdf, normalPdf, normalQuantile } from './normal.js';
import { betaIncomplete, erfc, lnGamma } from './special.js';
import { tCdf, tQuantile, tSurvival } from './t.js';

// Reference values: SciPy 1.18.1 (docs/results/stats-oracle.txt). Relative tolerance 1e-12 unless stated.
const close = (actual: number, expected: number, rel = 1e-12, abs = 1e-300): void => {
  expect(Math.abs(actual - expected)).toBeLessThanOrEqual(Math.max(abs, rel * Math.abs(expected)));
};

describe('special functions vs SciPy', () => {
  it('lnGamma', () => {
    for (const [x, want] of oracle.lnGamma) close(lnGamma(x), want, 1e-13, 1e-14);
  });
  it('erfc, including the tails', () => {
    for (const [z, want] of oracle.erfc) close(erfc(z), want, 1e-13);
  });
  it('regularised incomplete beta', () => {
    for (const [a, b, x, want] of oracle.betaIncomplete)
      close(betaIncomplete(a, b, x), want, 1e-12, 1e-15);
  });
  it('rejects non-positive lnGamma arguments', () => {
    expect(() => lnGamma(0)).toThrow(RangeError);
  });
});

describe('normal distribution vs SciPy', () => {
  it('CDF, both tails', () => {
    for (const [x, want] of oracle.normalCdf) close(normalCdf(x), want, 1e-13);
  });
  it('quantile, including p = 1e-12 and 1 − 1e-8', () => {
    for (const [p, want] of oracle.normalQuantile) close(normalQuantile(p), want, 1e-11, 1e-12);
  });
  it('quantile and CDF are inverses', () => {
    for (const p of [1e-6, 0.01, 0.3, 0.5, 0.7, 0.99, 1 - 1e-6])
      close(normalCdf(normalQuantile(p)), p, 1e-12, 1e-15);
  });
  it('is antisymmetric: Φ⁻¹(1 − p) = −Φ⁻¹(p) (1 − p is itself rounded, so to 1e-12 rather than exactly)', () => {
    for (const p of [0.001, 0.05, 0.2, 0.45])
      close(normalQuantile(1 - p), -normalQuantile(p), 1e-12);
    // exactly antisymmetric for a probability and its stored complement
    const upper = 0.95;
    expect(normalQuantile(upper)).toBe(-normalQuantile(1 - upper));
  });
  it('density at 0 and the end points', () => {
    close(normalPdf(0), 0.3989422804014327);
    expect(normalQuantile(0)).toBe(-Infinity);
    expect(normalQuantile(1)).toBe(Infinity);
    expect(() => normalQuantile(1.1)).toThrow(RangeError);
  });
});

describe('Student t distribution vs SciPy', () => {
  it('quantile (including df = 1, a non-integer df and large df)', () => {
    for (const [p, df, want] of oracle.tQuantile) close(tQuantile(p, df), want, 1e-11);
  });
  it('CDF', () => {
    for (const [t, df, want] of oracle.tCdf) close(tCdf(t, df), want, 1e-12, 1e-15);
  });
  it('survival function in the far tail', () => {
    for (const [t, df, want] of oracle.tSurvival) close(tSurvival(t, df), want, 1e-11, 1e-15);
  });
  it('matches the published table value t(0.95, 10) = 1.8125 (Student t table, 4 decimals)', () => {
    expect(tQuantile(0.95, 10)).toBeCloseTo(1.8125, 4);
  });
  it('quantile is odd and memoised consistently', () => {
    expect(tQuantile(0.05, 9)).toBe(-tQuantile(0.95, 9));
    expect(tQuantile(0.95, 9)).toBe(tQuantile(0.95, 9));
    expect(tQuantile(0.5, 3)).toBe(0);
  });
  it('rejects bad arguments', () => {
    expect(() => tQuantile(0, 5)).toThrow(RangeError);
    expect(() => tCdf(1, 0)).toThrow(RangeError);
  });
});
