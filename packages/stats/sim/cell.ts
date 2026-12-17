/**
 * Runs one cell: generates S independent replicates, evaluates every method on each (common random numbers) and
 * returns per-cell aggregates. Deterministic: every draw comes from a seed derived by SHA-256 from the master seed,
 * the cell id and the replicate index. Nothing here depends on wall-clock time, worker count or machine state.
 */
import { unwrap } from '@driftguard/core';

import { analyze, casesNeeded, combine } from '../src/index.js';
import type { ItemAnalysis } from '../src/index.js';
import { bcaFitOf, bcaUpperLimit, Xoshiro128 } from '../src/internal.js';
import { evaluateReplicate, engineInput } from './comparators.js';
import type { MethodKey, MethodRecord, ReplicateEval, Verdict } from './comparators.js';
import {
  calibrate,
  dataSeed,
  generateMultiMetric,
  generateReplicate,
  generateSharedBaseline,
  metricIntercept,
  shapeParams,
  solveBeta,
} from './dgm.js';
import type { Calibration, Replicate } from './dgm.js';
import { bcaSalted, bcaWithB } from './internal-runs.js';
import { MASTER } from './scenarios.js';
import type { CellSpec } from './scenarios.js';

export const M_VALUES = [0, 5, 10, 20] as const;

function need<T>(value: T | undefined, what: string): T {
  if (value === undefined) throw new Error(`simulation invariant broken: missing ${what}`);
  return value;
}
const BATCHES = 10;

export interface GuardCounts {
  pass: number;
  fail: number;
  inc: number;
  guardIn: number;
  cover: number;
  missHi: number;
  missLo: number;
}
export interface MethodAgg {
  reps: number;
  /** Verdict counts before any guard. */
  raw: { pass: number; fail: number; inc: number };
  /** Guarded counts for each non-zero-difference guard m (degenerate guard always on). Keys "0", "5", "10", "20". */
  byM: Record<string, GuardCounts>;
  /** Coverage over all replicates, no guard (intervals only). */
  all: { cover: number; missHi: number; missLo: number; withInterval: number };
  widthSum: number;
  widthCount: number;
  nonFinite: number;
}

export interface Indicator {
  /** Per batch (10): pass and fail counts of B1 with m = 0. */
  batchPass: number[];
  batchFail: number[];
  /** Lag-1 products for the autocorrelation check. */
  lagPass: {
    sumXY: number;
    sumX: number;
    sumY: number;
    sumXX: number;
    sumYY: number;
    pairs: number;
  };
  lagFail: {
    sumXY: number;
    sumX: number;
    sumY: number;
    sumXX: number;
    sumYY: number;
    pairs: number;
  };
}

export interface CellChecks {
  seedsDistinct: boolean;
  fingerprintsDistinct: boolean;
  /** B-PR equals B1 bit for bit at r = 1 (counts of replicates checked and mismatches). */
  bprIdentity: { checked: number; mismatches: number };
  /** Swap mirror and permutation invariance on the first replicates (hypotheses V7). */
  mirror: { checks: number; failures: number; maxError: number };
  permutation: { checks: number; failures: number };
  b0Identity: { checked: number; mismatches: number };
  v4: null | {
    reps: number;
    passProduction: number;
    failProduction: number;
    passSalted: number;
    failSalted: number;
    verdictDisagree: number;
  };
}

export interface CellResult {
  id: string;
  spec: CellSpec;
  status: 'ok' | 'infeasible';
  calibration: { beta: number; gamma: number; sigmaD: number | null; target: number } | null;
  S: number;
  methods: Partial<Record<MethodKey, MethodAgg>>;
  moments: { estSum: number; estSumSq: number; nPairedSum: number; sdSum: number };
  corr: [number, number, number, number, number, number];
  indicator: Indicator | null;
  guidance: {
    popNNeeded: number | null;
    conservativeAtLeast: number;
    pointAtLeast: number;
    counted: number;
  } | null;
  checks: CellChecks | null;
  bsize: null | {
    B: number;
    passB: number;
    failB: number;
    pass4k: number;
    fail4k: number;
    reps: number;
    disagree: number;
  };
  shared: null | Record<
    string,
    {
      K: number;
      baselines: number;
      passSum: number;
      passSq: number;
      failSum: number;
      failSq: number;
    }
  >;
  multi: null | Record<string, MultiAgg>;
}

export interface MultiAgg {
  reps: number;
  anyFailUnadjusted: number;
  anyFailCombine: number;
  anyFailBonferroni: number;
  overallPassCombine: number;
  overallPassUnadjusted: number;
  fallbackFamilies: number;
}

export interface CellRun {
  result: CellResult;
  /** First 8 bytes of every BCa seed (for the whole-run distinctness check V3); never written to the output file. */
  seeds: BigUint64Array;
}

function emptyGuard(): GuardCounts {
  return { pass: 0, fail: 0, inc: 0, guardIn: 0, cover: 0, missHi: 0, missLo: 0 };
}
function emptyAgg(): MethodAgg {
  return {
    reps: 0,
    raw: { pass: 0, fail: 0, inc: 0 },
    byM: Object.fromEntries(M_VALUES.map((m) => [String(m), emptyGuard()])),
    all: { cover: 0, missHi: 0, missLo: 0, withInterval: 0 },
    widthSum: 0,
    widthCount: 0,
    nonFinite: 0,
  };
}

export function guarded(verdict: Verdict, rec: MethodRecord, nNonzero: number, m: number): Verdict {
  return rec.degenerate || nNonzero < m ? 'inconclusive' : verdict;
}

function addRecord(agg: MethodAgg, rec: MethodRecord, nNonzero: number, truth: number): void {
  agg.reps++;
  if (rec.verdict === 'pass') agg.raw.pass++;
  else if (rec.verdict === 'fail') agg.raw.fail++;
  else agg.raw.inc++;
  const finite = Number.isFinite(rec.lo) && Number.isFinite(rec.hi) && Number.isFinite(rec.est);
  if (rec.interval && !finite) agg.nonFinite++;
  if (rec.interval) {
    agg.all.withInterval++;
    if (rec.lo <= truth && truth <= rec.hi) agg.all.cover++;
    if (rec.hi < truth) agg.all.missHi++;
    if (rec.lo > truth) agg.all.missLo++;
  }
  for (const m of M_VALUES) {
    const g = need(agg.byM[String(m)], `guard counts for m=${String(m)}`);
    const v = guarded(rec.verdict, rec, nNonzero, m);
    if (v === 'pass') g.pass++;
    else if (v === 'fail') g.fail++;
    else g.inc++;
    if (!rec.degenerate && nNonzero >= m && rec.interval) {
      g.guardIn++;
      if (rec.lo <= truth && truth <= rec.hi) g.cover++;
      if (rec.hi < truth) g.missHi++;
      if (rec.lo > truth) g.missLo++;
      if (m === 0 && finite) {
        agg.widthSum += rec.hi - rec.lo;
        agg.widthCount++;
      }
    } else if (!rec.interval) {
      g.guardIn += !rec.degenerate && nNonzero >= m ? 1 : 0;
    }
  }
}

const bitsEqual = (a: number, b: number): boolean => Object.is(a, b);

function seedPrefix(seedHex: string | null): bigint {
  return seedHex === null ? 0n : BigInt(`0x${seedHex.slice(0, 16)}`);
}

function swapInput(input: ReturnType<typeof engineInput>): ReturnType<typeof engineInput> {
  return {
    ...input,
    items: input.items.map((i) => ({
      caseId: i.caseId,
      baseline: i.candidate,
      candidate: i.baseline,
    })),
  };
}

function checkInvariance(
  input: ReturnType<typeof engineInput>,
  methods: readonly ('b1' | 'bca' | 'tango')[],
  checks: CellChecks,
): void {
  const swapped = swapInput(input);
  const reversed = { ...input, items: [...input.items].reverse() };
  for (const method of methods) {
    const a = unwrap(analyze(input, { method }));
    const s = unwrap(analyze(swapped, { method }));
    const p = unwrap(analyze(reversed, { method }));
    const err = Math.max(
      Math.abs(s.ciLow + a.ciHigh),
      Math.abs(s.ciHigh + a.ciLow),
      Math.abs(s.estimate + a.estimate),
    );
    checks.mirror.checks++;
    const exact = method === 'b1';
    const seedSame = a.method.seedHex === s.method.seedHex;
    if ((exact ? err !== 0 : err > 1e-12) || !seedSame) checks.mirror.failures++;
    checks.mirror.maxError = Math.max(checks.mirror.maxError, err);
    checks.permutation.checks++;
    if (
      !bitsEqual(a.ciLow, p.ciLow) ||
      !bitsEqual(a.ciHigh, p.ciHigh) ||
      a.method.seedHex !== p.method.seedHex ||
      a.outcome !== p.outcome
    ) {
      checks.permutation.failures++;
    }
  }
}

function lagInit(): Indicator['lagPass'] {
  return { sumXY: 0, sumX: 0, sumY: 0, sumXX: 0, sumYY: 0, pairs: 0 };
}
function lagAdd(l: Indicator['lagPass'], x: number, y: number): void {
  l.sumXY += x * y;
  l.sumX += x;
  l.sumY += y;
  l.sumXX += x * x;
  l.sumYY += y * y;
  l.pairs++;
}

/** Bonferroni on the fail side (the documented fallback of spec §9), computed for comparison in G6. */
function bonferroniFail(items: readonly ItemAnalysis[]): boolean {
  const K = items.length;
  const alpha = 0.05;
  return items.some((item) => {
    if (item.outcome !== 'fail') return false;
    if (item.method.id === 'bca') {
      const fit = bcaFitOf(item);
      const upper = fit === undefined ? null : bcaUpperLimit(fit, alpha / K);
      return upper !== null && upper < -item.tolerance;
    }
    return item.pFail !== null && item.pFail <= alpha / K;
  });
}

export function runCell(spec: CellSpec): CellRun {
  if (spec.kind === 'shared') return runShared(spec);
  if (spec.kind === 'multi') return runMulti(spec);
  return runStandard(spec);
}

function baseResult(spec: CellSpec, cal: Calibration | null): CellResult {
  return {
    id: spec.id,
    spec,
    status: 'ok',
    calibration:
      cal === null
        ? null
        : { beta: cal.beta, gamma: cal.gamma, sigmaD: cal.sigmaD, target: cal.target },
    S: spec.S,
    methods: {},
    moments: { estSum: 0, estSumSq: 0, nPairedSum: 0, sdSum: 0 },
    corr: [0, 0, 0, 0, 0, 0],
    indicator: null,
    guidance: null,
    checks: null,
    bsize: null,
    shared: null,
    multi: null,
  };
}

function runStandard(spec: CellSpec): CellRun {
  const target = spec.deltaRatio * spec.delta;
  const cal = calibrate(spec.shape, spec.scale, spec.r, target);
  if (!cal.feasible) {
    return {
      result: { ...baseResult(spec, cal), status: 'infeasible' },
      seeds: new BigUint64Array(0),
    };
  }
  const result = baseResult(spec, cal);
  const aggs: Partial<Record<MethodKey, MethodAgg>> = {};
  const seeds: bigint[] = [];
  const fingerprints = new Set<string>();
  const indicator: Indicator = {
    batchPass: new Array<number>(BATCHES).fill(0),
    batchFail: new Array<number>(BATCHES).fill(0),
    lagPass: lagInit(),
    lagFail: lagInit(),
  };
  const checks: CellChecks = {
    seedsDistinct: true,
    fingerprintsDistinct: true,
    bprIdentity: { checked: 0, mismatches: 0 },
    mirror: { checks: 0, failures: 0, maxError: 0 },
    permutation: { checks: 0, failures: 0 },
    b0Identity: { checked: 0, mismatches: 0 },
    v4:
      spec.v4 === true
        ? {
            reps: 0,
            passProduction: 0,
            failProduction: 0,
            passSalted: 0,
            failSalted: 0,
            verdictDisagree: 0,
          }
        : null,
  };
  const popSigma = cal.sigmaD;
  const popNNeeded = popSigma === null ? null : casesNeeded(popSigma, spec.delta, 0.05, 0.8);
  const guidance = { popNNeeded, conservativeAtLeast: 0, pointAtLeast: 0, counted: 0 };
  let prevPass = -1;
  let prevFail = -1;
  const batchSize = Math.ceil(spec.S / BATCHES);
  const wanted = spec.methods;

  for (let rep = 0; rep < spec.S; rep++) {
    const runBca = spec.bcaReps === undefined || rep < spec.bcaReps;
    const methods = runBca
      ? wanted
      : wanted.filter((m) => m !== 'bca' && m !== 'pct' && m !== 'signflip');
    const rng = Xoshiro128.fromHex(dataSeed(MASTER, spec.id, rep, 'data'));
    const replicate: Replicate = generateReplicate(
      rng,
      `${spec.id}:${String(rep)}`,
      spec.shape,
      spec.scale,
      spec.n,
      spec.r,
      cal,
    );
    const ev: ReplicateEval = evaluateReplicate(
      replicate,
      spec.scale,
      spec.delta,
      methods,
      spec.classA,
    );

    for (const [key, rec] of Object.entries(ev.methods) as [MethodKey, MethodRecord][]) {
      const agg = (aggs[key] ??= emptyAgg());
      addRecord(agg, rec, ev.nNonzero, target);
    }
    const b1 = need(ev.methods.b1, 'B1 record');
    result.moments.estSum += b1.est;
    result.moments.estSumSq += b1.est * b1.est;
    result.moments.nPairedSum += ev.nPaired;
    result.moments.sdSum += ev.sdDiff;
    for (let i = 0; i < 6; i++) result.corr[i] = (result.corr[i] ?? 0) + (ev.corr[i] ?? 0);

    // V5/V6 indicators (B1, m = 0, degenerate guard on)
    const v = guarded(b1.verdict, b1, ev.nNonzero, 0);
    const pass = v === 'pass' ? 1 : 0;
    const fail = v === 'fail' ? 1 : 0;
    const batch = Math.min(BATCHES - 1, Math.floor(rep / batchSize));
    indicator.batchPass[batch] = (indicator.batchPass[batch] ?? 0) + pass;
    indicator.batchFail[batch] = (indicator.batchFail[batch] ?? 0) + fail;
    if (prevPass >= 0) {
      lagAdd(indicator.lagPass, prevPass, pass);
      lagAdd(indicator.lagFail, prevFail, fail);
    }
    prevPass = pass;
    prevFail = fail;

    if (popNNeeded !== null && ev.nNeeded !== null && ev.nNeededConservative !== null) {
      guidance.counted++;
      if (ev.nNeeded >= popNNeeded) guidance.pointAtLeast++;
      if (ev.nNeededConservative >= popNNeeded) guidance.conservativeAtLeast++;
    }

    if (ev.seedHex !== null) {
      seeds.push(seedPrefix(ev.seedHex));
      const fpRng = Xoshiro128.fromHex(ev.seedHex);
      const fp: number[] = [];
      for (let k = 0; k < 8; k++) fp.push(fpRng.nextBelow(Math.max(2, ev.nPaired)));
      fingerprints.add(fp.join(','));
    }

    // identities (V7)
    if (spec.r === 1 && ev.methods.bpr !== undefined) {
      checks.bprIdentity.checked++;
      const p = ev.methods.bpr;
      if (!bitsEqual(p.lo, b1.lo) || !bitsEqual(p.hi, b1.hi) || p.verdict !== b1.verdict)
        checks.bprIdentity.mismatches++;
    }
    if (ev.methods.b0 !== undefined) {
      checks.b0Identity.checked++;
      if ((ev.methods.b0.verdict === 'pass') !== b1.est > -spec.delta)
        checks.b0Identity.mismatches++;
    }
    const input = engineInput(replicate, spec.scale, spec.delta);
    if (rep < 2 && spec.n <= 1000) {
      const list: ('b1' | 'bca' | 'tango')[] = ['b1'];
      if (runBca) list.push('bca');
      if (spec.classA) list.push('tango');
      checkInvariance(input, list, checks);
    }
    if (checks.v4 !== null && ev.seedHex !== null) {
      const salted = bcaSalted(input, ev.seedHex, 'v4-independent');
      const prod = need(ev.methods.bca, 'BCa record');
      checks.v4.reps++;
      if (prod.verdict === 'pass') checks.v4.passProduction++;
      if (prod.verdict === 'fail') checks.v4.failProduction++;
      if (salted.unguarded.outcome === 'pass') checks.v4.passSalted++;
      if (salted.unguarded.outcome === 'fail') checks.v4.failSalted++;
      if (salted.unguarded.outcome !== prod.verdict) checks.v4.verdictDisagree++;
    }
    if (spec.kind === 'bsize' && spec.bCompare !== undefined) {
      const big = bcaWithB(input, spec.bCompare);
      const prod = need(ev.methods.bca, 'BCa record');
      const acc = (result.bsize ??= {
        B: spec.bCompare,
        passB: 0,
        failB: 0,
        pass4k: 0,
        fail4k: 0,
        reps: 0,
        disagree: 0,
      });
      acc.reps++;
      if (big.unguarded.outcome === 'pass') acc.passB++;
      if (big.unguarded.outcome === 'fail') acc.failB++;
      if (prod.verdict === 'pass') acc.pass4k++;
      if (prod.verdict === 'fail') acc.fail4k++;
      if (big.unguarded.outcome !== prod.verdict) acc.disagree++;
    }
  }

  const sorted = [...seeds].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  for (let i = 1; i < sorted.length; i++)
    if (sorted[i] === sorted[i - 1]) checks.seedsDistinct = false;
  checks.fingerprintsDistinct = fingerprints.size === seeds.length;
  result.methods = aggs;
  result.indicator = indicator;
  result.guidance = guidance;
  result.checks = checks;
  return { result, seeds: BigUint64Array.from(sorted) };
}

// ------------------------------------------------------------------------------------------------ G5
function runShared(spec: CellSpec): CellRun {
  const K = spec.nCandidates ?? 20;
  const cal = calibrate('base', spec.scale, spec.r, spec.deltaRatio * spec.delta);
  const result = baseResult(spec, cal);
  const stats: Record<
    string,
    {
      K: number;
      baselines: number;
      passSum: number;
      passSq: number;
      failSum: number;
      failSq: number;
    }
  > = {
    b1: { K, baselines: 0, passSum: 0, passSq: 0, failSum: 0, failSq: 0 },
    bca: { K, baselines: 0, passSum: 0, passSq: 0, failSum: 0, failSq: 0 },
  };
  for (let rep = 0; rep < spec.S; rep++) {
    const rng = Xoshiro128.fromHex(dataSeed(MASTER, spec.id, rep, 'data'));
    const sb = generateSharedBaseline(
      rng,
      `${spec.id}:${String(rep)}`,
      spec.scale,
      spec.n,
      spec.r,
      K,
      cal,
    );
    const counts = { b1: [0, 0], bca: [0, 0] };
    for (let k = 0; k < K; k++) {
      const input = {
        scale: spec.scale === 'binary' ? ('binary' as const) : ('continuous' as const),
        delta: spec.delta,
        items: sb.caseIds.map((caseId, i) => ({
          caseId: `${caseId}:cand${String(k)}`,
          baseline: sb.baseline[i] ?? null,
          candidate: (sb.candidates[k] ?? [])[i] ?? null,
        })),
      };
      for (const method of ['b1', 'bca'] as const) {
        const item = unwrap(analyze(input, { method }));
        const c = counts[method];
        if (item.outcome === 'pass') c[0] = (c[0] ?? 0) + 1;
        if (item.outcome === 'fail') c[1] = (c[1] ?? 0) + 1;
      }
    }
    for (const method of ['b1', 'bca'] as const) {
      const s = stats[method];
      const [p, f] = counts[method];
      if (s === undefined) continue;
      s.baselines++;
      s.passSum += p ?? 0;
      s.passSq += (p ?? 0) ** 2;
      s.failSum += f ?? 0;
      s.failSq += (f ?? 0) ** 2;
    }
  }
  result.shared = stats;
  return { result, seeds: new BigUint64Array(0) };
}

// ------------------------------------------------------------------------------------------------ G6
function runMulti(spec: CellSpec): CellRun {
  const K = spec.K ?? 2;
  const rho = spec.rhoMetric ?? 0;
  const p = shapeParams('base');
  const targets = Array.from({ length: K }, (_, k) =>
    spec.situation === 'one-margin' && k > 0 ? 0.1 : -spec.delta,
  );
  const betas = targets.map((t, k) => solveBeta(p.mu + metricIntercept(k, K), p.sTheta, p.sEps, t));
  const result = baseResult(spec, null);
  const aggs: Record<string, MultiAgg> = {};
  for (const method of ['b1', 'bca'] as const) {
    aggs[method] = {
      reps: 0,
      anyFailUnadjusted: 0,
      anyFailCombine: 0,
      anyFailBonferroni: 0,
      overallPassCombine: 0,
      overallPassUnadjusted: 0,
      fallbackFamilies: 0,
    };
  }
  for (let rep = 0; rep < spec.S; rep++) {
    const rng = Xoshiro128.fromHex(dataSeed(MASTER, spec.id, rep, 'data'));
    const mm = generateMultiMetric(rng, `${spec.id}:${String(rep)}`, spec.n, spec.r, betas, rho);
    for (const method of ['b1', 'bca'] as const) {
      const items = mm.metrics.map((metric, k) =>
        unwrap(
          analyze(
            {
              scale: 'binary' as const,
              delta: spec.delta,
              items: mm.caseIds.map((caseId, i) => ({
                caseId: `${caseId}:m${String(k)}`,
                baseline: metric.baseline[i] ?? null,
                candidate: metric.candidate[i] ?? null,
              })),
            },
            { method },
          ),
        ),
      );
      const agg = need(aggs[method], 'multiplicity accumulator');
      const combined = combine(items);
      agg.reps++;
      if (items.some((i) => i.outcome === 'fail')) agg.anyFailUnadjusted++;
      if (combined.outcome === 'fail') agg.anyFailCombine++;
      if (bonferroniFail(items)) agg.anyFailBonferroni++;
      if (combined.outcome === 'pass') agg.overallPassCombine++;
      if (items.every((i) => i.outcome === 'pass')) agg.overallPassUnadjusted++;
      if (combined.multiplicity === 'bonferroni_fallback') agg.fallbackFamilies++;
    }
  }
  result.multi = aggs;
  return { result, seeds: new BigUint64Array(0) };
}
