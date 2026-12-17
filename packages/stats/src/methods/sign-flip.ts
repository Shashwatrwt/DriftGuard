import { Xoshiro128 } from '../rng.js';
import { sum } from './paired-t.js';

export interface SignFlipFit {
  /** One-sided p-value of H0_pass (Delta ≤ −delta): small means "pass". */
  pPass: number;
  /** One-sided p-value of H0_fail (Delta ≥ −delta): small means "fail". */
  pFail: number;
  exact: boolean;
  /** Number of sign patterns used (2ⁿ when exact). */
  patterns: number;
}

const EXACT_MAX_N = 16;
const TIE = 1e-12;

/**
 * M2b: sign-flip permutation test on e_i = d_i + delta (spec §6). Exact enumeration for n ≤ 16, otherwise `B`
 * random sign vectors from the seeded stream with the (count + 1)/(B + 1) correction. It is exact only for
 * symmetric differences at Delta = −delta; the simulation exists to show that it is not valid otherwise.
 * Verdicts and p-values only: there is no interval.
 */
export function signFlip(d: Float64Array, delta: number, seedHex: string, B: number): SignFlipFit {
  const n = d.length;
  if (n < 1) throw new RangeError('signFlip: need at least 1 case');
  const e = new Float64Array(n);
  for (let i = 0; i < n; i++) e[i] = (d[i] ?? 0) + delta;
  const observed = sum(e);
  let upper = 0;
  let lower = 0;
  if (n <= EXACT_MAX_N) {
    const total = 2 ** n;
    for (let mask = 0; mask < total; mask++) {
      let t = 0;
      for (let i = 0; i < n; i++) t += ((mask >>> i) & 1) === 1 ? (e[i] ?? 0) : -(e[i] ?? 0);
      if (t >= observed - TIE) upper++;
      if (t <= observed + TIE) lower++;
    }
    return { pPass: upper / total, pFail: lower / total, exact: true, patterns: total };
  }
  const rng = Xoshiro128.fromHex(seedHex);
  for (let b = 0; b < B; b++) {
    let t = 0;
    let bits = 0;
    for (let i = 0; i < n; i++) {
      if (i % 32 === 0) bits = rng.nextU32();
      t += ((bits >>> (i % 32)) & 1) === 1 ? (e[i] ?? 0) : -(e[i] ?? 0);
    }
    if (t >= observed - TIE) upper++;
    if (t <= observed + TIE) lower++;
  }
  return { pPass: (upper + 1) / (B + 1), pFail: (lower + 1) / (B + 1), exact: false, patterns: B };
}
