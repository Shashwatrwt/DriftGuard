import { unwrap } from '@driftguard/core';

import { analyze } from './analyze.js';
import type { AnalyzeOptions } from './analyze.js';
import { Xoshiro128 } from './rng.js';
import type { ItemAnalysis } from './types.js';

export interface TestItem {
  caseId: string;
  baseline: { mean: number; nRepeats: number } | null;
  candidate: { mean: number; nRepeats: number } | null;
}
export interface TestInput {
  scale: 'binary' | 'continuous';
  items: TestItem[];
  delta: number;
}

export const id = (i: number): string => `case-${String(i).padStart(6, '0')}`;

/** Continuous-scale input whose case differences are exactly `ds` (baseline 0.5, candidate 0.5 + d). */
export function fromDifferences(ds: readonly number[], delta = 0.05, repeats = 1): TestInput {
  return {
    scale: 'continuous',
    delta,
    items: ds.map((d, i) => ({
      caseId: id(i),
      baseline: { mean: 0.5, nRepeats: repeats },
      candidate: { mean: 0.5 + d, nRepeats: repeats },
    })),
  };
}

/** Binary Class A input: one repeat per case, `b` and `c` are 0/1 scores. */
export function fromBinaryPairs(
  pairs: readonly (readonly [0 | 1, 0 | 1])[],
  delta = 0.05,
): TestInput {
  return {
    scale: 'binary',
    delta,
    items: pairs.map(([b, c], i) => ({
      caseId: id(i),
      baseline: { mean: b, nRepeats: 1 },
      candidate: { mean: c, nRepeats: 1 },
    })),
  };
}

export const run = (input: unknown, options?: AnalyzeOptions): ItemAnalysis =>
  unwrap(analyze(input, options));

/** Deterministic Fisher–Yates shuffle (seeded; the tests never use Math.random). */
export function shuffled<T>(xs: readonly T[], seedHex: string): T[] {
  const rng = Xoshiro128.fromHex(seedHex);
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = rng.nextBelow(i + 1);
    const a = out[i] as T;
    out[i] = out[j] as T;
    out[j] = a;
  }
  return out;
}

/** n differences from a seeded generator: a mixture of exact zeros and uniform values in [lo, hi]. */
export function randomDifferences(
  n: number,
  seedHex: string,
  lo: number,
  hi: number,
  zeroShare = 0.3,
): number[] {
  const rng = Xoshiro128.fromHex(seedHex);
  return Array.from({ length: n }, () =>
    rng.nextFloat() < zeroShare ? 0 : lo + (hi - lo) * rng.nextFloat(),
  );
}
