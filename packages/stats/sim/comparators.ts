/**
 * Per-replicate evaluation of every method (hypotheses §4). The production methods (B1, BCa, Tango) are obtained from
 * the PUBLIC `analyze`; the comparators below are simulation-only and deliberately wrong or weak (spec §6):
 *
 *   b0   naive threshold on the point estimate, no interval          bpr   attempts treated as independent
 *   pct  percentile bootstrap (same resamples as BCa)                bpr2  attempt-level Welch, unpaired
 *   b2   unpaired Welch on case means                                signflip  sign-flip test at −δ, verdicts only
 */
import { unwrap } from '@driftguard/core';

import { analyze } from '../src/index.js';
import {
  bcaFitOf,
  classify,
  prepare,
  quantileType7,
  saltSeedHex,
  signFlip,
  tQuantile,
} from '../src/internal.js';
import type { ItemAnalysis } from '../src/index.js';
import type { Replicate } from './dgm.js';

export type MethodKey = 'b0' | 'b1' | 'bca' | 'tango' | 'pct' | 'signflip' | 'bpr' | 'bpr2' | 'b2';
export type Verdict = 'pass' | 'fail' | 'inconclusive';

export const ALL_METHODS: readonly MethodKey[] = [
  'b0',
  'b1',
  'bca',
  'tango',
  'pct',
  'signflip',
  'bpr',
  'bpr2',
  'b2',
];

export const SIGN_FLIP_B = 2000;
const ALPHA = 0.05;

export interface MethodRecord {
  /** Verdict of the interval rule, before any guard. */
  verdict: Verdict;
  est: number;
  lo: number;
  hi: number;
  /** False for methods without an interval (b0, signflip): excluded from coverage. */
  interval: boolean;
  /** The engine's degenerate guard (range of d, or unstable BCa). */
  degenerate: boolean;
}

export interface ReplicateEval {
  methods: Partial<Record<MethodKey, MethodRecord>>;
  nPaired: number;
  nNonzero: number;
  /** B1 guidance outputs, for criteria C5/C5b. */
  nNeeded: number | null;
  nNeededConservative: number | null;
  sdDiff: number;
  /** BCa seed (production derivation), when BCa was run. */
  seedHex: string | null;
  /** Realised correlation inputs over paired cases: Σxb, Σxc, Σxb², Σxc², Σxbxc, count. */
  corr: [number, number, number, number, number, number];
}

function fromItem(item: ItemAnalysis): MethodRecord {
  return {
    verdict: item.unguarded.outcome,
    est: item.estimate,
    lo: item.ciLow,
    hi: item.ciHigh,
    interval: true,
    degenerate: item.guard.degenerate,
  };
}

function viaInterval(
  est: number,
  lo: number,
  hi: number,
  delta: number,
  degenerate: boolean,
): MethodRecord {
  return { verdict: classify(lo, hi, delta).outcome, est, lo, hi, interval: true, degenerate };
}

export function engineInput(rep: Replicate, scale: 'binary' | 'beta', delta: number) {
  return {
    scale: scale === 'binary' ? ('binary' as const) : ('continuous' as const),
    delta,
    items: rep.cases.map((c) => ({
      caseId: c.caseId,
      baseline: c.baseline,
      candidate: c.candidate,
    })),
  };
}

/** Welch interval from two samples' (n, mean, variance); df rounded so the memoised t-quantile table stays small. */
function welch(
  nb: number,
  mb: number,
  vb: number,
  nc: number,
  mc: number,
  vc: number,
): { est: number; lo: number; hi: number } {
  const est = mc - mb;
  const sb = vb / nb;
  const sc = vc / nc;
  const se2 = sb + sc;
  if (!(se2 > 0) || nb < 2 || nc < 2) return { est, lo: est, hi: est };
  const df = Math.max(1, Math.round(se2 ** 2 / ((sb * sb) / (nb - 1) + (sc * sc) / (nc - 1))));
  const t = tQuantile(1 - ALPHA, df);
  const se = Math.sqrt(se2);
  return { est, lo: est - t * se, hi: est + t * se };
}

export function evaluateReplicate(
  rep: Replicate,
  scale: 'binary' | 'beta',
  delta: number,
  methods: readonly MethodKey[],
  classA: boolean,
): ReplicateEval {
  const input = engineInput(rep, scale, delta);
  const out: Partial<Record<MethodKey, MethodRecord>> = {};
  const want = new Set(methods);

  const b1Item = unwrap(analyze(input, { method: 'b1' }));
  out.b1 = fromItem(b1Item);
  const estimate = b1Item.estimate;
  const nPaired = b1Item.nPaired;
  const nNonzero = b1Item.guard.nNonzero;
  const rangeDegenerate = b1Item.guard.degenerate;

  let bcaItem: ItemAnalysis | null = null;
  if (want.has('bca') || want.has('pct') || want.has('signflip')) {
    bcaItem = unwrap(analyze(input, { method: 'bca' }));
    if (want.has('bca')) out.bca = fromItem(bcaItem);
  }
  if (want.has('tango') && classA)
    out.tango = fromItem(unwrap(analyze(input, { method: 'tango' })));

  if (want.has('b0')) {
    out.b0 = {
      verdict: estimate > -delta ? 'pass' : 'fail',
      est: estimate,
      lo: estimate,
      hi: estimate,
      interval: false,
      degenerate: rangeDegenerate,
    };
  }

  if (want.has('pct') && bcaItem !== null) {
    const fit = bcaFitOf(bcaItem);
    if (fit !== undefined) {
      const lo = quantileType7(fit.sorted, ALPHA);
      const hi = quantileType7(fit.sorted, 1 - ALPHA);
      out.pct = viaInterval(fit.estimate, lo, hi, delta, bcaItem.guard.degenerate);
    }
  }

  if (want.has('signflip') && bcaItem !== null) {
    const prepared = unwrap(prepare(input));
    const seed = saltSeedHex(bcaItem.method.seedHex ?? '', 'sign-flip');
    const fit = signFlip(prepared.d, delta, seed, SIGN_FLIP_B);
    out.signflip = {
      verdict: fit.pPass <= ALPHA ? 'pass' : fit.pFail <= ALPHA ? 'fail' : 'inconclusive',
      est: estimate,
      lo: Number.NEGATIVE_INFINITY,
      hi: Number.POSITIVE_INFINITY,
      interval: false,
      degenerate: rangeDegenerate,
    };
  }

  // B-PR: B1 with SE = s / sqrt(Σ r_i), r_i the mean of the two sides' repeat counts (equals n exactly at r = 1).
  let totalRepeats = 0;
  const xb: number[] = [];
  const xc: number[] = [];
  let sbA = 0;
  let sbQ = 0;
  let nbA = 0;
  let scA = 0;
  let scQ = 0;
  let ncA = 0;
  const corr: [number, number, number, number, number, number] = [0, 0, 0, 0, 0, 0];
  for (const c of rep.cases) {
    nbA += c.attempts.nb;
    sbA += c.attempts.sb;
    sbQ += c.attempts.qb;
    ncA += c.attempts.nc;
    scA += c.attempts.sc;
    scQ += c.attempts.qc;
    if (c.baseline !== null && c.candidate !== null) {
      totalRepeats += (c.baseline.nRepeats + c.candidate.nRepeats) / 2;
      xb.push(c.baseline.mean);
      xc.push(c.candidate.mean);
      corr[0] += c.baseline.mean;
      corr[1] += c.candidate.mean;
      corr[2] += c.baseline.mean ** 2;
      corr[3] += c.candidate.mean ** 2;
      corr[4] += c.baseline.mean * c.candidate.mean;
      corr[5] += 1;
    }
  }
  if (want.has('bpr') && nPaired >= 2) {
    const se = b1Item.sdDiff / Math.sqrt(totalRepeats);
    const t = tQuantile(1 - ALPHA, nPaired - 1);
    out.bpr = viaInterval(estimate, estimate - t * se, estimate + t * se, delta, rangeDegenerate);
  }
  if (want.has('bpr2') && nbA >= 2 && ncA >= 2) {
    const mb = sbA / nbA;
    const mc = scA / ncA;
    const vb = Math.max(0, (sbQ - nbA * mb * mb) / (nbA - 1));
    const vc = Math.max(0, (scQ - ncA * mc * mc) / (ncA - 1));
    const w = welch(nbA, mb, vb, ncA, mc, vc);
    out.bpr2 = viaInterval(w.est, w.lo, w.hi, delta, rangeDegenerate);
  }
  if (want.has('b2') && xb.length >= 2) {
    const n = xb.length;
    const mb = corr[0] / n;
    const mc = corr[1] / n;
    const vb = Math.max(0, (corr[2] - n * mb * mb) / (n - 1));
    const vc = Math.max(0, (corr[3] - n * mc * mc) / (n - 1));
    const w = welch(n, mb, vb, n, mc, vc);
    out.b2 = viaInterval(w.est, w.lo, w.hi, delta, rangeDegenerate);
  }

  return {
    methods: out,
    nPaired,
    nNonzero,
    nNeeded: b1Item.power.nNeeded,
    nNeededConservative: b1Item.power.nNeededConservative,
    sdDiff: b1Item.sdDiff,
    seedHex: bcaItem?.method.seedHex ?? null,
    corr,
  };
}
