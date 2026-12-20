import { unwrap } from '@driftguard/core';
import { describe, expect, it } from 'vitest';

import { combine } from './multiplicity.js';
import { analyzeInternal } from './analyze.js';
import type { InternalOptions } from './analyze.js';
import { fromDifferences, randomDifferences } from './test-helpers.js';
import type { ItemAnalysis } from './types.js';

const seedHex = (n: number): string => n.toString(16).padStart(2, '0').repeat(32);
/** The interval rule alone: N_MIN is bypassed so that hand-sized items (30…60 cases) can exercise `combine`. */
const run = (input: unknown, options: InternalOptions = {}): ItemAnalysis =>
  unwrap(analyzeInternal(input, { ...options, nMin: 1 }));

const passing = (): ItemAnalysis =>
  run(fromDifferences(randomDifferences(40, seedHex(1), -0.02, 0.05, 0), 0.2), { method: 'b1' });
const inconclusive = (): ItemAnalysis => {
  const raw = randomDifferences(30, seedHex(2), -0.4, 0.4, 0);
  const m = raw.reduce((a, b) => a + b, 0) / raw.length;
  return run(
    fromDifferences(
      raw.map((v) => v - m - 0.05),
      0.05,
    ),
    { method: 'b1' },
  );
};
/** A `fail` item carrying a chosen one-sided p-value (the interval rule already says fail; Holm decides). */
const failing = (pFail: number): ItemAnalysis => ({
  ...passing(),
  outcome: 'fail',
  reasonCode: 'ci_below_tolerance',
  pFail,
});

describe('combine: overall verdict and the pass side (intersection–union)', () => {
  it('a single item is returned unchanged, with no multiplicity step', () => {
    const item = passing();
    expect(combine([item])).toStrictEqual({
      outcome: 'pass',
      items: [item],
      multiplicity: 'none',
      fallbackReason: null,
    });
    const f = failing(0.04);
    expect(combine([f]).outcome).toBe('fail'); // K = 1: Holm with one hypothesis = the unadjusted rule
  });
  it('all items pass ⇒ pass; one inconclusive ⇒ inconclusive; any fail ⇒ fail (fail > inconclusive > pass)', () => {
    expect(passing().outcome).toBe('pass');
    expect(inconclusive().outcome).toBe('inconclusive');
    expect(combine([passing(), passing(), passing()]).outcome).toBe('pass');
    expect(combine([passing(), inconclusive()]).outcome).toBe('inconclusive');
    expect(combine([passing(), inconclusive(), failing(0.0001)]).outcome).toBe('fail');
  });
  it('no items: inconclusive', () => {
    expect(combine([]).outcome).toBe('inconclusive');
  });
  it('pass is not adjusted for the number of items (no alpha is spent on the pass side)', () => {
    const many = Array.from({ length: 12 }, passing);
    const result = combine(many);
    expect(result.outcome).toBe('pass');
    expect(result.items.every((i) => i.outcome === 'pass')).toBe(true);
  });
});

describe('combine: Holm on the fail side (hand-computed)', () => {
  it('K = 3, p = 0.001, 0.02, 0.04: thresholds α/3 = 0.0167, α/2 = 0.025, α = 0.05 → all three confirmed', () => {
    const r = combine([failing(0.04), failing(0.001), failing(0.02)]);
    expect(r.multiplicity).toBe('holm');
    expect(r.items.map((i) => i.outcome)).toEqual(['fail', 'fail', 'fail']);
  });
  it('K = 3, p = 0.001, 0.03, 0.04: 0.03 > 0.025 stops the procedure → only the first stays a fail', () => {
    const r = combine([failing(0.001), failing(0.03), failing(0.04)]);
    expect(r.items.map((i) => i.outcome)).toEqual(['fail', 'inconclusive', 'inconclusive']);
    expect(r.items[1]?.reasonCode).toBe('multiplicity_unconfirmed_fail');
    expect(r.outcome).toBe('fail');
  });
  it('K = 3, p = 0.02, 0.03, 0.04: 0.02 > 0.0167 rejects nothing → the family is inconclusive, never pass', () => {
    const r = combine([failing(0.02), failing(0.03), failing(0.04)]);
    expect(r.items.map((i) => i.reasonCode)).toEqual(
      Array<string>(3).fill('multiplicity_unconfirmed_fail'),
    );
    expect(r.outcome).toBe('inconclusive');
  });
  it('an item that is not a fail candidate is never rejected and does not block the others (it sorts last)', () => {
    const r = combine([failing(0.001), passing(), inconclusive()]);
    expect(r.items[0]?.outcome).toBe('fail'); // 0.001 ≤ 0.05/3
    expect(r.items[1]?.outcome).toBe('pass');
  });
  it('adjusting never creates a fail and never turns a candidate into a pass', () => {
    for (const p of [0.0001, 0.01, 0.03, 0.049]) {
      const r = combine([failing(p), failing(p), failing(p), failing(p)]);
      for (const item of r.items) expect(['fail', 'inconclusive']).toContain(item.outcome);
    }
  });
});

describe('combine: documented Bonferroni fallback for BCa', () => {
  const strong = (): ItemAnalysis => {
    const item = run(fromDifferences(randomDifferences(60, seedHex(3), -0.5, -0.3, 0), 0.05), {
      method: 'bca',
    });
    expect(item.outcome).toBe('fail');
    return item;
  };

  it('a clear regression has no usable BCa p-value (margin outside the resampled range) → fallback, still a fail', () => {
    const item = strong();
    expect(item.pFail).toBeNull();
    const r = combine([item, passing()]);
    expect(r.multiplicity).toBe('bonferroni_fallback');
    expect(r.fallbackReason).toBe('margin_outside_resample_range');
    expect(r.items[0]?.outcome).toBe('fail'); // its upper limit at one-sided level α/2 is still below −δ
    expect(r.outcome).toBe('fail');
  });
  it('under the fallback a b1 item must clear α/K, which is stricter than Holm', () => {
    const r = combine([strong(), failing(0.03)]);
    expect(r.multiplicity).toBe('bonferroni_fallback');
    expect(r.items[1]).toMatchObject({
      outcome: 'inconclusive',
      reasonCode: 'multiplicity_unconfirmed_fail',
    });
    // The same b1 p-value is confirmed by Holm in a family with no unstable BCa item: 0.03 ≤ 0.05/1 after the 0.001 step.
    expect(combine([failing(0.001), failing(0.03)]).items[1]?.outcome).toBe('fail');
  });
  it('a BCa item without a usable fit (for example a copy that lost its resamples) cannot be confirmed: conservative', () => {
    const copy: ItemAnalysis = { ...strong() };
    const r = combine([copy, passing()]);
    expect(r.multiplicity).toBe('bonferroni_fallback');
    expect(r.items[0]?.outcome).toBe('inconclusive');
  });
  it('B too small for α/K: the tail is not resolved → fallback', () => {
    const item = {
      ...passing(),
      method: { id: 'bca' as const, alpha: 0.05, B: 100, seedHex: seedHex(4) },
    };
    const f = {
      ...item,
      outcome: 'fail' as const,
      reasonCode: 'ci_below_tolerance' as const,
      pFail: 0.0001,
    };
    const r = combine([f, passing(), passing(), passing()]);
    expect(r.fallbackReason).toBe('tail_not_resolved_by_B');
  });
});
