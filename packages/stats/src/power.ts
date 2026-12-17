import { normalQuantile } from './distributions/normal.js';
import { tQuantile } from './distributions/t.js';
import { NONZERO_TOLERANCE } from './input.js';
import type { PreparedCases } from './input.js';
import { mean, sum } from './methods/paired-t.js';
import type { PowerGuidance } from './types.js';

export const DEFAULT_TARGET_POWER = 0.8;
const REPEAT_GRID = [1, 3, 5, 10, Infinity];

/**
 * Cases needed for `power` to PASS when the true Delta is 0: n solves (t_{1−alpha, n−1} + z_power)·sigma/√n = delta
 * (fixed-point iteration on a real-valued df; deterministic). Null when sigma or delta is not positive.
 */
export function casesNeeded(
  sigma: number,
  delta: number,
  alpha: number,
  power: number,
): number | null {
  if (!(sigma > 0) || !(delta > 0)) return null;
  const zPower = normalQuantile(power);
  let n = (((normalQuantile(1 - alpha) + zPower) * sigma) / delta) ** 2;
  for (let i = 0; i < 60; i++) {
    const t = tQuantile(1 - alpha, Math.max(1, n - 1));
    const next = (((t + zPower) * sigma) / delta) ** 2;
    const converged = Math.abs(next - n) < 1e-9;
    n = next;
    if (converged) break;
  }
  return Math.max(2, Math.ceil(n));
}

/**
 * Power guidance (spec §10). Arithmetic on the observed SD of the case differences; it is not a verdict and never
 * changes one. `estimate` is only used for nothing here: kept out on purpose.
 */
export function powerGuidance(
  cases: PreparedCases,
  sdDiff: number,
  alpha: number,
  targetPower: number = DEFAULT_TARGET_POWER,
): PowerGuidance {
  const n = cases.n;
  let nNonzero = 0;
  for (let i = 0; i < n; i++) if (Math.abs(cases.d[i] ?? 0) > NONZERO_TOLERANCE) nNonzero++;
  const base = {
    targetPower,
    sdDiff,
    changeRate: n === 0 ? 0 : nNonzero / n,
    nNonzero,
  };
  if (n < 2 || !(sdDiff > 0)) {
    return {
      ...base,
      certifiableDelta: null,
      mde: null,
      nNeeded: null,
      nNeededConservative: null,
      varianceSplit: { estimable: false },
    };
  }
  const zPower = normalQuantile(targetPower);
  const shift = ((tQuantile(1 - alpha, n - 1) + zPower) * sdDiff) / Math.sqrt(n);
  const conservativeSd = sdDiff * (1 + normalQuantile(0.8) / Math.sqrt(2 * (n - 1)));
  return {
    ...base,
    certifiableDelta: shift,
    mde: cases.delta + shift,
    nNeeded: casesNeeded(sdDiff, cases.delta, alpha, targetPower),
    nNeededConservative: casesNeeded(conservativeSd, cases.delta, alpha, targetPower),
    varianceSplit: varianceSplit(cases, sdDiff, alpha, targetPower),
  };
}

function varianceSplit(
  cases: PreparedCases,
  sdDiff: number,
  alpha: number,
  targetPower: number,
): PowerGuidance['varianceSplit'] {
  const n = cases.n;
  if (cases.scale !== 'binary') return { estimable: false };
  for (let i = 0; i < n; i++) {
    if ((cases.baselineRepeats[i] ?? 0) < 2 || (cases.candidateRepeats[i] ?? 0) < 2) {
      return { estimable: false };
    }
  }
  // Unbiased within-case variance of a binary mean: m(1 − m)/(r − 1).
  const within = new Float64Array(n);
  const repeats = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const mb = cases.baselineMean[i] ?? 0;
    const mc = cases.candidateMean[i] ?? 0;
    const rb = cases.baselineRepeats[i] ?? 2;
    const rc = cases.candidateRepeats[i] ?? 2;
    within[i] = (mb * (1 - mb)) / (rb - 1) + (mc * (1 - mc)) / (rc - 1);
    repeats[i] = (rb + rc) / 2;
  }
  const total = sdDiff * sdDiff;
  const tauSq = Math.max(0, total - mean(within));
  const withinSq = total - tauSq;
  const meanRepeats = sum(repeats) / n;
  return {
    estimable: true,
    tauSq,
    withinSq,
    meanRepeats,
    nNeededByRepeats: REPEAT_GRID.map((r) => ({
      repeats: r,
      nNeeded: casesNeeded(
        Math.sqrt(tauSq + (Number.isFinite(r) ? (withinSq * meanRepeats) / r : 0)),
        cases.delta,
        alpha,
        targetPower,
      ),
    })),
  };
}
