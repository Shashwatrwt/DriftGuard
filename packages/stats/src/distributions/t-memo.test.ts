import { describe, expect, it } from 'vitest';

import { casesNeeded } from '../power.js';
import { T_QUANTILE_MEMO_MAX, tQuantile, tQuantileMemoSize } from '../internal.js';

/**
 * Regression: `tQuantile` kept every result forever, keyed by (p, df). `casesNeeded` iterates a fixed point on a
 * real-valued df, so every analysed replicate (every verdict, in production) added about 14 to 76 new keys that never
 * repeat across analyses: about 1.5 to 4 KB retained per analysis, until the full simulation ran out of memory.
 * The memo is a pure cache of a deterministic function, so bounding it cannot change any output.
 */
describe('t-quantile memo is bounded', () => {
  it('stays within its bound over many analyses with fractional df, as casesNeeded makes them', () => {
    // 600 analyses with different SDs (each call iterates a fixed point on a real-valued df: about 7 new keys)
    for (let i = 0; i < 600; i++) casesNeeded(0.15 + i * 0.0007, 0.05, 0.05, 0.8);
    expect(tQuantileMemoSize()).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
    // and many more, to be sure that the size is bounded, not just slow to grow
    for (let i = 0; i < 3000; i++) casesNeeded(0.2 + i * 0.00011, 0.05, 0.05, 0.8);
    expect(tQuantileMemoSize()).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
  });

  it('stays within its bound over many distinct integer df', () => {
    for (let df = 1; df <= 3 * T_QUANTILE_MEMO_MAX; df++) tQuantile(0.95, df);
    expect(tQuantileMemoSize()).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
  });

  it('a repeated call is served from the memo (no growth) and the bound never changes a value', () => {
    const before = tQuantile(0.975, 17.25);
    const size = tQuantileMemoSize();
    expect(tQuantile(0.975, 17.25)).toBe(before);
    expect(tQuantileMemoSize()).toBe(size);
    // push the entry out, then recompute: bit-identical (the memo only caches a deterministic function)
    for (let df = 1000; df < 1000 + 2 * T_QUANTILE_MEMO_MAX; df++) tQuantile(0.9, df + 0.5);
    expect(tQuantile(0.975, 17.25)).toBe(before);
  });

  it('casesNeeded is unchanged by eviction', () => {
    const sds = Array.from({ length: 50 }, (_, i) => 0.12 + i * 0.011);
    const first = sds.map((s) => casesNeeded(s, 0.05, 0.05, 0.8));
    for (let df = 5000; df < 5000 + 2 * T_QUANTILE_MEMO_MAX; df++) tQuantile(0.9, df + 0.25);
    expect(sds.map((s) => casesNeeded(s, 0.05, 0.05, 0.8))).toEqual(first);
  });
});
