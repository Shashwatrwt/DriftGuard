import { describe, expect, it } from 'vitest';

import { casesNeeded } from '../power.js';
import { T_QUANTILE_MEMO_MAX, tQuantile, tQuantileMemoSize } from '../internal.js';

/**
 * Regression: `tQuantile` kept every result forever, keyed by (p, df). `casesNeeded` iterates a fixed point on a
 * real-valued df, so every analysed replicate (every verdict, in production) added about 14 to 76 new keys that never
 * repeat across analyses: about 1.5 to 4 KB retained per analysis, until the full simulation ran out of memory.
 * The memo is a pure cache of a deterministic function, so bounding it cannot change any output.
 *
 * The bound is one rule: when the memo is full it is emptied (`quantileMemo.clear()`), so one observed eviction
 * exercises every branch of it. Each test therefore stops at the FIRST eviction instead of filling the memo
 * several times over (the earlier versions made about 82,000 uncached quantiles, which took 10 to 12 s when
 * the whole workspace's tests ran in parallel on 4 CPUs; docs/results/test-stability-timeouts.txt).
 * A test cannot pass vacuously: if no eviction happens within `cap` calls, it fails.
 */

/**
 * Calls `step(0..cap-1)` until the memo size is seen to DROP (the `clear()`), checking the size after every call.
 * Returns the call index at which it dropped (null if it never did) and the largest size seen.
 */
function fillUntilEvicted(
  step: (i: number) => void,
  cap: number,
): { evictedAt: number | null; maxSize: number } {
  let maxSize = 0;
  for (let i = 0; i < cap; i++) {
    const before = tQuantileMemoSize();
    step(i);
    const after = tQuantileMemoSize();
    maxSize = Math.max(maxSize, after);
    if (after < before) return { evictedAt: i, maxSize };
  }
  return { evictedAt: null, maxSize };
}

/**
 * Explicit per-test timeout (not the 5 s default, and no global change). CPU-bound: about 0.25 to 0.28 s each alone
 * (11 runs before the change: 0.5 to 0.84 s each). The 11 s is EXTRAPOLATED, not measured under that condition: the
 * M2b-1 runs, on a more loaded machine, slowed the OLD versions by up to 18.6x (12.4 s against 0.67 s alone); applied to
 * the new alone time that is about 5.2 s, and 11 s = ceil(2 x 5.2 s). The machine has not been that loaded since, so the
 * post-change runs (worst 2.5 s) show today's margin only, they do not test the extrapolation.
 * Evidence and the measurements it rests on: docs/results/test-stability-timeouts.txt.
 */
const LOADED_MACHINE_TIMEOUT_MS = 11_000;

describe('t-quantile memo is bounded', () => {
  it(
    'stays within its bound over many analyses with fractional df, as casesNeeded makes them',
    () => {
      // Each call iterates a fixed point on a real-valued df: 14 or more new keys that never repeat across SDs.
      const { evictedAt, maxSize } = fillUntilEvicted((i) => {
        casesNeeded(0.15 + i * 0.00011, 0.05, 0.05, 0.8);
      }, 3600);
      expect(
        evictedAt,
        'the memo was never emptied: it is not bounded, or the bound moved',
      ).not.toBeNull();
      expect(maxSize).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
      expect(tQuantileMemoSize()).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
    },
    LOADED_MACHINE_TIMEOUT_MS,
  );

  it(
    'stays within its bound over many distinct integer df',
    () => {
      const { evictedAt, maxSize } = fillUntilEvicted((i) => {
        tQuantile(0.95, i + 1);
      }, 3 * T_QUANTILE_MEMO_MAX);
      expect(
        evictedAt,
        'the memo was never emptied: it is not bounded, or the bound moved',
      ).not.toBeNull();
      expect(maxSize).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
      // The claim is about the number of distinct keys, not their size; a few large df keep the old range covered.
      for (const df of [10_000, 20_000, 3 * T_QUANTILE_MEMO_MAX]) tQuantile(0.95, df);
      expect(tQuantileMemoSize()).toBeLessThanOrEqual(T_QUANTILE_MEMO_MAX);
    },
    LOADED_MACHINE_TIMEOUT_MS,
  );

  it(
    'a repeated call is served from the memo (no growth) and the bound never changes a value',
    () => {
      const before = tQuantile(0.975, 17.25);
      const size = tQuantileMemoSize();
      expect(tQuantile(0.975, 17.25)).toBe(before);
      expect(tQuantileMemoSize()).toBe(size);
      // push the entry out (the memo is emptied, so it cannot survive), then recompute: bit-identical (the memo
      // only caches a deterministic function)
      const { evictedAt } = fillUntilEvicted((i) => {
        tQuantile(0.9, 1000.5 + i);
      }, 2 * T_QUANTILE_MEMO_MAX);
      expect(evictedAt, 'the entry was never pushed out').not.toBeNull();
      expect(tQuantile(0.975, 17.25)).toBe(before);
    },
    LOADED_MACHINE_TIMEOUT_MS,
  );

  it(
    'casesNeeded is unchanged by eviction',
    () => {
      const sds = Array.from({ length: 50 }, (_, i) => 0.12 + i * 0.011);
      const first = sds.map((s) => casesNeeded(s, 0.05, 0.05, 0.8));
      const { evictedAt } = fillUntilEvicted((i) => {
        tQuantile(0.9, 5000.25 + i);
      }, 2 * T_QUANTILE_MEMO_MAX);
      expect(evictedAt, 'the memo was never emptied between the two computations').not.toBeNull();
      expect(sds.map((s) => casesNeeded(s, 0.05, 0.05, 0.8))).toEqual(first);
    },
    LOADED_MACHINE_TIMEOUT_MS,
  );
});
