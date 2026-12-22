import { describe, expect, it } from 'vitest';

import { analyze, CLASS_CONFIG } from './analyze.js';
import { analyzeInternal } from './analyze.js';
import type { InternalOptions } from './analyze.js';
import { oracle } from './oracle-fixtures.js';
import { deriveSeedHex, ENGINE_VERSION, saltSeedHex } from './seed.js';
import {
  fromBinaryPairs,
  fromDifferences,
  id,
  randomDifferences,
  run,
  shuffled,
} from './test-helpers.js';
import type { Outcome } from './types.js';
import { unwrap } from '@driftguard/core';

const rank: Record<Outcome, number> = { fail: 0, inconclusive: 1, pass: 2 };
const seedHex = (n: number): string => n.toString(16).padStart(2, '0').repeat(32);
/**
 * The interval rule alone: N_MIN is bypassed so that hand-sized inputs (20…60 cases) can exercise it. The production
 * N_MIN (30 for Class A, 300 for Class B) is tested in 'production configuration per class' below.
 */
const runInterval = (input: unknown, options: InternalOptions = {}) =>
  unwrap(analyzeInternal(input, { ...options, nMin: 1 }));

describe('end to end, hand-computed and oracle fixtures', () => {
  it('n = 20 oracle fixture: B1 interval, outcome `pass` (lo −0.0363 > −δ = −0.05)', () => {
    const r = runInterval(fromDifferences(oracle.tInterval20.d, 0.05), { method: 'b1' });
    expect(r.ciLow).toBeCloseTo(oracle.tInterval20.lo, 9);
    expect(r.ciHigh).toBeCloseTo(oracle.tInterval20.hi, 9);
    expect(r).toMatchObject({
      outcome: 'pass',
      reasonCode: 'ci_within_tolerance',
      nPaired: 20,
      ciLevel: 0.9,
      tolerance: 0.05,
      inputClass: 'B',
      validated: true,
      engineVersion: ENGINE_VERSION,
    });
  });
  it('the three outcomes and the boundary rule `lo > −δ`, `hi < −δ` (hand-built differences)', () => {
    const base = randomDifferences(60, seedHex(1), -0.04, 0.04, 0);
    expect(runInterval(fromDifferences(base, 0.2)).outcome).toBe('pass');
    expect(
      runInterval(
        fromDifferences(
          base.map((v) => v - 0.3),
          0.05,
        ),
      ).outcome,
    ).toBe('fail');
    // Differences recentred so that their mean is exactly −δ: the interval must contain −δ.
    const raw = randomDifferences(25, seedHex(2), -0.4, 0.4, 0);
    const rawMean = raw.reduce((a, b) => a + b, 0) / raw.length;
    const straddling = raw.map((v) => v - rawMean - 0.05);
    const r = runInterval(fromDifferences(straddling, 0.05));
    expect(r.outcome).toBe('inconclusive');
    expect(r.reasonCode).toBe('ci_straddles_tolerance');
    expect(r.estimate).toBeCloseTo(-0.05, 12);
  });
});

describe('invariants', () => {
  const ds = randomDifferences(40, seedHex(3), -0.2, 0.15);

  it('swapping baseline and candidate flips the sign: B1 exactly, BCa to 1e-12, same seed', () => {
    const forward = fromDifferences(ds, 0.05);
    const swapped = {
      ...forward,
      items: forward.items.map((i) => ({ ...i, baseline: i.candidate, candidate: i.baseline })),
    };
    for (const method of ['b1', 'bca'] as const) {
      const a = run(forward, { method });
      const b = run(swapped, { method });
      expect(b.estimate).toBeCloseTo(-a.estimate, 14);
      expect(b.ciLow).toBeCloseTo(-a.ciHigh, 12);
      expect(b.ciHigh).toBeCloseTo(-a.ciLow, 12);
      expect(b.method.seedHex).toBe(a.method.seedHex);
    }
    const a = run(forward, { method: 'b1' });
    const b = run(swapped, { method: 'b1' });
    expect(b.ciLow).toBe(-a.ciHigh);
  });

  it('mirror also holds on a lattice with many ties (binary differences −1/0/1), where mid-ranks matter', () => {
    // Resample means then equal the estimate exactly in a large share of resamples, so z0 depends on how ties are
    // ranked: a strict "<" is not antisymmetric under d → −d, mid-ranks are. 36 zeros, 7 gains, 3 losses.
    const pairs: (readonly [0 | 1, 0 | 1])[] = [
      ...Array.from({ length: 18 }, () => [0, 0] as const),
      ...Array.from({ length: 18 }, () => [1, 1] as const),
      ...Array.from({ length: 7 }, () => [0, 1] as const),
      ...Array.from({ length: 3 }, () => [1, 0] as const),
    ];
    const forward = fromBinaryPairs(pairs, 0.05);
    const swapped = {
      ...forward,
      items: forward.items.map((i) => ({ ...i, baseline: i.candidate, candidate: i.baseline })),
    };
    for (const method of ['b1', 'bca', 'tango'] as const) {
      const a = run(forward, { method });
      const b = run(swapped, { method });
      expect(b.ciLow).toBeCloseTo(-a.ciHigh, 12);
      expect(b.ciHigh).toBeCloseTo(-a.ciLow, 12);
    }
  });

  it('permuting the cases changes nothing, bit for bit (BCa included)', () => {
    const input = fromDifferences(ds, 0.05);
    for (const method of ['b1', 'bca'] as const) {
      const reference = run(input, { method });
      for (const salt of [10, 11, 12]) {
        const permuted = { ...input, items: shuffled(input.items, seedHex(salt)) };
        expect(run(permuted, { method })).toStrictEqual(reference);
      }
    }
  });

  it('a case present in both runs is counted once whatever its position; unpaired cases are excluded and reported', () => {
    const input = fromDifferences(ds, 0.05);
    const withUnpaired = {
      ...input,
      items: [
        ...input.items,
        { caseId: 'extra-a', baseline: { mean: 0.5, nRepeats: 1 }, candidate: null },
        { caseId: 'extra-b', baseline: null, candidate: { mean: 0.6, nRepeats: 1 } },
        { caseId: 'extra-c', baseline: null, candidate: { mean: 0.7, nRepeats: 1 } },
      ],
    };
    const r = run(withUnpaired, { method: 'b1' });
    expect(r).toMatchObject({ nPaired: 40, nBaselineOnly: 1, nCandidateOnly: 2 });
    expect(r.pairedFraction).toBeCloseTo(40 / 43, 14);
    expect(r.ciLow).toBe(run(input, { method: 'b1' }).ciLow);
  });

  it('identical baseline and candidate never fail; all-equal differences are `degenerate_variance`, not a pass', () => {
    const same = fromDifferences(new Array<number>(500).fill(0), 0.05);
    for (const method of ['b1', 'bca'] as const) {
      const r = run(same, { method });
      expect([r.ciLow, r.ciHigh]).toEqual([0, 0]);
      expect(r.unguarded.outcome).toBe('pass'); // what a zero-width interval would claim
      expect(r.outcome).toBe('inconclusive');
      expect(r.reasonCode).toBe('degenerate_variance');
      expect(r.guard.degenerate).toBe(true);
    }
  });

  /**
   * Explicit per-test timeout (not the 5 s default, and no global change). CPU-bound: 150 trials x 2 methods, 95% of
   * it the BCa bootstrap (B = 4000, 23.2 M draws), about 0.39 s alone. T = ceil(2 x worst duration seen under load)
   * to a whole second = ceil(2 x 6.905 s) = 14 s. The worst seen was 6905 ms in a local parallel `pnpm test` in the
   * slow state (3 of 4 such runs exceeded 5 s: 5270, 6905, 5505 ms); one GitHub CI run took 6195 ms (user-reported).
   * That is about 18x the alone time; 14 s is 36x. The slow state itself is unexplained, and 2x is a heuristic from
   * five slow-state observations, not a guarantee. The 150 trials are the claim and are not reduced.
   * Evidence: docs/results/stats-timeout-baseline.txt.
   */
  const SEEDED_TRIALS_TIMEOUT_MS = 14_000;

  it(
    'whenever every difference is ≥ 0 no method fails, over 150 seeded trials (hi ≥ mean ≥ 0 > −δ)',
    () => {
      for (let trial = 0; trial < 150; trial++) {
        const n = 20 + (trial % 41);
        const d = randomDifferences(n, seedHex(trial + 20), 0, 0.5, trial % 3 === 0 ? 0.9 : 0.2);
        const input = fromDifferences(d, 0.01 + (trial % 5) * 0.02);
        for (const method of ['b1', 'bca'] as const) {
          const r = runInterval(input, { method });
          expect(r.unguarded.outcome).not.toBe('fail');
          expect(r.outcome).not.toBe('fail');
        }
      }
    },
    SEEDED_TRIALS_TIMEOUT_MS,
  );

  it('is monotone in δ (a pass stays a pass for a larger margin; a fail stays a fail for a smaller one)', () => {
    for (const shift of [0.0, -0.05, -0.15, -0.3]) {
      const d = randomDifferences(50, seedHex(5), -0.2, 0.25, 0).map((v) => v + shift);
      let previous = -1;
      for (const delta of [0.01, 0.03, 0.05, 0.1, 0.2, 0.4]) {
        const r = rank[runInterval(fromDifferences(d, delta), { method: 'b1' }).outcome];
        expect(r).toBeGreaterThanOrEqual(previous);
        previous = r;
      }
    }
  });

  it('is monotone in a uniform improvement of the candidate', () => {
    const d = randomDifferences(50, seedHex(6), -0.15, 0.1, 0);
    let previous = -1;
    for (const shift of [-0.3, -0.15, -0.05, 0, 0.05, 0.15]) {
      const r =
        rank[
          runInterval(
            fromDifferences(
              d.map((v) => v + shift),
              0.05,
            ),
            { method: 'b1' },
          ).outcome
        ];
      expect(r).toBeGreaterThanOrEqual(previous);
      previous = r;
    }
  });

  it('repeats are not independent observations: scaling every nRepeats with the same means leaves B1 unchanged', () => {
    const makeInput = (r: number) => ({
      scale: 'binary' as const,
      delta: 0.05,
      items: Array.from({ length: 30 }, (_, i) => ({
        caseId: id(i),
        baseline: { mean: ((i % 3) + 1) / 3 === 1 ? 1 : (i % 3) / 3, nRepeats: 3 * r },
        candidate: { mean: ((i + 1) % 4) / 3 > 1 ? 1 : ((i + 1) % 4) / 3, nRepeats: 3 * r },
      })),
    });
    const one = run(makeInput(1), { method: 'b1' });
    const ten = run(makeInput(10), { method: 'b1' });
    expect([ten.ciLow, ten.ciHigh, ten.estimate, ten.sdDiff]).toEqual([
      one.ciLow,
      one.ciHigh,
      one.estimate,
      one.sdDiff,
    ]);
    // BCa with the same seed behaves the same (the default seed legitimately changes with the repeat counts).
    const seedOverride = seedHex(7);
    const a = unwrap(
      analyzeInternal(makeInput(1), { method: 'bca', seedHexOverride: seedOverride }),
    );
    const b = unwrap(
      analyzeInternal(makeInput(10), { method: 'bca', seedHexOverride: seedOverride }),
    );
    expect([b.ciLow, b.ciHigh]).toEqual([a.ciLow, a.ciHigh]);
    expect(run(makeInput(1), { method: 'bca' }).method.seedHex).not.toBe(
      run(makeInput(10), { method: 'bca' }).method.seedHex,
    );
  });
});

describe('guards (they only ever map to inconclusive)', () => {
  const strongRegression = fromDifferences(randomDifferences(60, seedHex(8), -0.5, -0.3, 0), 0.05);

  it('below N_MIN the verdict is always inconclusive/insufficient_paired_cases, whatever the interval says', () => {
    const small = fromDifferences(
      randomDifferences(CLASS_CONFIG.B.nMin - 1, seedHex(9), -0.5, -0.3, 0),
      0.05,
    );
    const r = run(small, { method: 'b1' });
    expect(r.unguarded.outcome).toBe('fail');
    expect(r).toMatchObject({ outcome: 'inconclusive', reasonCode: 'insufficient_paired_cases' });
    expect(runInterval(strongRegression, { method: 'b1' }).outcome).toBe('fail');
  });
  it('N_MIN is applied at exactly the configured size', () => {
    const at = unwrap(analyzeInternal(strongRegression, { method: 'b1', nMin: 60 }));
    const above = unwrap(analyzeInternal(strongRegression, { method: 'b1', nMin: 61 }));
    expect(at.outcome).toBe('fail');
    expect(above.reasonCode).toBe('insufficient_paired_cases');
  });
  it('the non-zero-difference guard m', () => {
    const d = [...new Array<number>(55).fill(0), 0.2, -0.2, 0.2, 0.2, -0.2];
    const input = fromDifferences(d, 0.05);
    expect(runInterval(input, { method: 'b1', m: 5 }).guard.nNonzero).toBe(5);
    expect(runInterval(input, { method: 'b1', m: 5 }).reasonCode).not.toBe('degenerate_variance');
    expect(runInterval(input, { method: 'b1', m: 6 })).toMatchObject({
      outcome: 'inconclusive',
      reasonCode: 'degenerate_variance',
    });
  });
  it('fewer than two paired cases: inconclusive with an explanation, never an error', () => {
    expect(run(fromDifferences([], 0.05))).toMatchObject({
      outcome: 'inconclusive',
      reasonCode: 'insufficient_paired_cases',
      nPaired: 0,
    });
    expect(run(fromDifferences([0.1], 0.05)).nPaired).toBe(1);
  });
});

describe('production configuration per class (spec §7.6, ADR 0014)', () => {
  // Class A (binary, r = 1): `loss` flips 1 → 0 (a regression), `same` stays 1, `gain` flips 0 → 1.
  const binaryPairs = (loss: number, same: number, gain: number): (readonly [0 | 1, 0 | 1])[] => [
    ...Array.from({ length: loss }, () => [1, 0] as const),
    ...Array.from({ length: same }, () => [1, 1] as const),
    ...Array.from({ length: gain }, () => [0, 1] as const),
  ];
  const classAFail = (n: number) => {
    const loss = Math.round(n * 0.67);
    return fromBinaryPairs(binaryPairs(loss, n - loss, 0));
  };
  const classAPass = (n: number) => fromBinaryPairs(binaryPairs(0, n - 1, 1));
  // Class B (everything else): continuous differences.
  const classBFail = (n: number) =>
    fromDifferences(randomDifferences(n, seedHex(50), -0.5, -0.3, 0), 0.05);
  const classBPass = (n: number) =>
    fromDifferences(randomDifferences(n, seedHex(51), -0.04, 0.04, 0), 0.2);
  const classBStraddle = (n: number) => {
    const raw = randomDifferences(n, seedHex(52), -0.4, 0.4, 0);
    const mean = raw.reduce((a, b) => a + b, 0) / raw.length;
    return fromDifferences(
      raw.map((v) => v - mean - 0.05),
      0.05,
    );
  };

  it('the selected configuration: B1 for both classes, N_MIN 30 (A) and 300 (B), m 0', () => {
    expect(CLASS_CONFIG).toEqual({
      A: { method: 'b1', nMin: 30, m: 0 },
      B: { method: 'b1', nMin: 300, m: 0 },
    });
  });

  describe.each([
    {
      cls: 'A' as const,
      nMin: 30,
      fail: classAFail,
      pass: classAPass,
      straddle: null,
    },
    {
      cls: 'B' as const,
      nMin: 300,
      fail: classBFail,
      pass: classBPass,
      straddle: classBStraddle,
    },
  ])('Class $cls, N_MIN $nMin', ({ cls, nMin, fail, pass, straddle }) => {
    it('below N_MIN a verdict the interval would give is inconclusive/insufficient_paired_cases, with power guidance', () => {
      for (const make of [fail, pass]) {
        const r = run(make(nMin - 1));
        expect(r.inputClass).toBe(cls);
        expect(r.nPaired).toBe(nMin - 1);
        expect(r.guard).toMatchObject({ nMin, m: 0 });
        expect(r.unguarded.outcome).not.toBe('inconclusive'); // the interval alone would have decided
        expect(r).toMatchObject({
          outcome: 'inconclusive',
          reasonCode: 'insufficient_paired_cases',
        });
        // Power guidance is still delivered: how many cases are needed, and what this size can certify.
        expect(r.power.sdDiff).toBeGreaterThan(0);
        expect(r.power.nNeeded).toBeGreaterThan(0);
        expect(r.power.nNeededConservative).toBeGreaterThanOrEqual(r.power.nNeeded ?? Infinity);
        expect(r.power.certifiableDelta).toBeGreaterThan(0);
        expect(r.power.mde).toBeGreaterThan(0);
      }
    });
    it('at N_MIN and above the verdict is exactly the interval rule (nothing else changes)', () => {
      for (const n of [nMin, nMin + 1, nMin + 70]) {
        const f = run(fail(n));
        expect(f).toMatchObject({ outcome: 'fail', reasonCode: 'ci_below_tolerance', nPaired: n });
        const p = run(pass(n));
        expect(p).toMatchObject({
          outcome: 'pass',
          reasonCode: 'ci_within_tolerance',
          nPaired: n,
        });
        for (const r of [f, p]) {
          expect({ outcome: r.outcome, reasonCode: r.reasonCode }).toEqual(r.unguarded);
        }
        if (straddle !== null) {
          expect(run(straddle(n))).toMatchObject({
            outcome: 'inconclusive',
            reasonCode: 'ci_straddles_tolerance',
          });
        }
      }
    });
    it('the guard changes only the verdict, never the interval or the estimate', () => {
      const below = run(fail(nMin - 1));
      const at = unwrap(analyzeInternal(fail(nMin - 1), { method: 'b1', nMin: nMin - 1 }));
      expect([below.ciLow, below.ciHigh, below.estimate]).toEqual([
        at.ciLow,
        at.ciHigh,
        at.estimate,
      ]);
      expect(at.outcome).toBe('fail');
    });
  });
});

describe('input validation (Zod at the boundary)', () => {
  const good = () => fromDifferences([0.1, 0.0, -0.1], 0.05);
  const refused = (input: unknown): string => {
    const r = analyze(input);
    expect(r.ok).toBe(false);
    return r.ok ? '' : JSON.stringify(r.error);
  };

  it('accepts a well-formed input', () => {
    expect(analyze(good()).ok).toBe(true);
  });
  it('refuses non-finite and out-of-range values, bad deltas, bad repeats and unknown scales', () => {
    expect(refused({ ...good(), delta: 0 })).toContain('delta');
    expect(refused({ ...good(), delta: 1 })).toContain('delta');
    expect(refused({ ...good(), delta: Number.NaN })).toContain('delta');
    expect(refused({ ...good(), scale: 'ordinal' })).toContain('scale');
    const bad = (patch: object) => ({ ...good(), items: [{ ...good().items[0], ...patch }] });
    expect(refused(bad({ candidate: { mean: Number.NaN, nRepeats: 1 } }))).toContain(
      'invalid_input',
    );
    expect(refused(bad({ candidate: { mean: Infinity, nRepeats: 1 } }))).toContain('invalid_input');
    expect(refused(bad({ candidate: { mean: 1.5, nRepeats: 1 } }))).toContain(
      'mean must be in [0, 1]',
    );
    expect(refused(bad({ candidate: { mean: 0.5, nRepeats: 0 } }))).toContain('invalid_input');
    expect(refused(bad({ candidate: { mean: 0.5, nRepeats: 1.5 } }))).toContain('invalid_input');
    expect(refused(bad({ baseline: null, candidate: null }))).toContain('both sides are null');
    expect(refused(bad({ caseId: '' }))).toContain('caseId');
    expect(refused(null)).toContain('invalid_input');
  });
  it('refuses duplicate case ids', () => {
    const g = good();
    expect(refused({ ...g, items: [...g.items, { ...g.items[0] }] })).toContain(
      'duplicate case id',
    );
  });
  it('binary scale: mean × nRepeats must be an integer; near-integers are snapped (Postgres avg() noise)', () => {
    const binary = (mean: number) => ({
      scale: 'binary',
      delta: 0.05,
      items: [
        { caseId: 'a', baseline: { mean: 0.5, nRepeats: 4 }, candidate: { mean, nRepeats: 3 } },
        {
          caseId: 'b',
          baseline: { mean: 0.25, nRepeats: 4 },
          candidate: { mean: 1 / 3, nRepeats: 3 },
        },
      ],
    });
    expect(refused(binary(0.5))).toContain('must be an integer');
    const noisy = run(binary(2 / 3 + 3e-12), { method: 'b1' });
    const exact = run(binary(2 / 3), { method: 'b1' });
    expect(noisy.estimate).toBe(exact.estimate);
  });
  it('refuses more than 100,000 cases', () => {
    const items = Array.from({ length: 100_001 }, (_, i) => ({
      caseId: id(i),
      baseline: { mean: 0.5, nRepeats: 1 },
      candidate: { mean: 0.5, nRepeats: 1 },
    }));
    expect(refused({ scale: 'continuous', delta: 0.05, items })).toContain('invalid_input');
  });
});

describe('classes, methods and the validated range', () => {
  it('binary with one repeat everywhere is Class A, otherwise Class B', () => {
    const pairs: [0 | 1, 0 | 1][] = [
      [0, 1],
      [1, 1],
      [1, 0],
      [0, 0],
      [1, 1],
    ];
    expect(run(fromBinaryPairs(pairs)).inputClass).toBe('A');
    expect(run({ ...fromBinaryPairs(pairs), scale: 'continuous' }).inputClass).toBe('B');
    const repeated = {
      ...fromBinaryPairs(pairs),
      items: fromBinaryPairs(pairs).items.map((i) => ({
        ...i,
        baseline: { mean: 1, nRepeats: 2 },
      })),
    };
    expect(run(repeated).inputClass).toBe('B');
  });
  it('Tango applies to Class A only', () => {
    const pairs: [0 | 1, 0 | 1][] = Array.from({ length: 30 }, (_, i) => [
      (i % 2) as 0 | 1,
      ((i >> 1) % 2) as 0 | 1,
    ]);
    const a = run(fromBinaryPairs(pairs), { method: 'tango' });
    expect(a.method.id).toBe('tango');
    const refused = analyze(fromDifferences([0.1, 0.2, 0.3]), { method: 'tango' });
    expect(refused.ok).toBe(false);
    if (!refused.ok) expect(refused.error.code).toBe('method_not_applicable');
  });
  it('above the validated range the same method runs, flagged `validated: false`, verdict not forced', () => {
    const d = randomDifferences(6000, seedHex(30), -0.3, -0.2, 0);
    const r = run(fromDifferences(d, 0.05), { method: 'b1' });
    expect(r.validated).toBe(false);
    expect(r.validatedRange).toEqual([20, 5000]);
    expect(r.outcome).toBe('fail');
    expect(run(fromDifferences(d.slice(0, 5000), 0.05), { method: 'b1' }).validated).toBe(true);
  });
});

describe('seed derivation (spec §8.2)', () => {
  const cases = [
    { caseId: 'a', repeatsBaseline: 3, repeatsCandidate: 3 },
    { caseId: 'b', repeatsBaseline: 1, repeatsCandidate: 5 },
  ];
  it('golden: SHA-256 of {"B":4000,"cases":[["a",3,3],["b",1,5]],"engine":"stats-0.1.0","method":"bca"} (hashlib)', () => {
    expect(deriveSeedHex('bca', 4000, cases)).toBe(
      'ca75250a39ba928a37ce1b2476722eb5edb53aed7420bbf76c5154181be87e2b',
    );
  });
  it('is symmetric in baseline/candidate repeat counts and depends on ids, repeats, B and method', () => {
    const swapped = cases.map((c) => ({
      ...c,
      repeatsBaseline: c.repeatsCandidate,
      repeatsCandidate: c.repeatsBaseline,
    }));
    const base = deriveSeedHex('bca', 4000, cases);
    expect(deriveSeedHex('bca', 4000, swapped)).toBe(base);
    expect(deriveSeedHex('bca', 4001, cases)).not.toBe(base);
    expect(deriveSeedHex('b1', 4000, cases)).not.toBe(base);
    const [c0, c1] = cases;
    if (c0 === undefined || c1 === undefined) throw new Error('fixture needs two cases');
    expect(deriveSeedHex('bca', 4000, [{ ...c0, caseId: 'z' }, c1])).not.toBe(base);
    expect(deriveSeedHex('bca', 4000, [{ ...c0, repeatsCandidate: 4 }, c1])).not.toBe(base);
    expect(saltSeedHex(base, 'x')).not.toBe(saltSeedHex(base, 'y'));
  });
  it('does not depend on any score: changing means (even by one ulp) leaves the seed and the resamples alone', () => {
    const input = fromDifferences(randomDifferences(30, seedHex(40), -0.1, 0.1), 0.05);
    const nudged = {
      ...input,
      items: input.items.map((i, k) => ({
        ...i,
        candidate: {
          mean: k === 3 ? (i.candidate?.mean ?? 0) + Number.EPSILON : (i.candidate?.mean ?? 0),
          nRepeats: 1,
        },
      })),
    };
    const a = run(input, { method: 'bca' });
    const b = run(nudged, { method: 'bca' });
    expect(b.method.seedHex).toBe(a.method.seedHex);
    expect(Math.abs(b.ciHigh - a.ciHigh)).toBeLessThan(1e-12); // smooth in the data: no reseeding jump
  });
  it('is stored in the output so a verdict can be reproduced, and a rerun reproduces it exactly', () => {
    const input = fromDifferences(randomDifferences(30, seedHex(41), -0.2, 0.1), 0.05);
    const first = run(input, { method: 'bca' });
    expect(first.method.seedHex).toMatch(/^[0-9a-f]{64}$/);
    expect(run(input, { method: 'bca' })).toStrictEqual(first);
  });
});

describe('golden determinism', () => {
  it('a fixed input gives these exact numbers on this Node major (a change here is a change of engine version)', () => {
    const r = runInterval(
      fromDifferences(
        oracle.bcaSkew.d.map((v) => v / 20),
        0.02,
      ),
      { method: 'bca' },
    );
    // Recorded from this implementation on Node v26.15.0, 2026-12-17; NOT an independent value (see oracle tests for those).
    expect(r.method.seedHex).toMatch(/^[0-9a-f]{64}$/);
    expect(r.method.seedHex).toBe(
      '73c5c06400b6c2116d3c34f66b2f9f12615ff1cb3ca1f0099d06e85b928555e4',
    );
    expect(r.ciLow).toBe(-0.0213384554166456);
    expect(r.ciHigh).toBe(0.03597287214667426);
    expect(r.outcome).toBe('inconclusive');
  });
});
