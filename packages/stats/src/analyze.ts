import { err, ok } from '@driftguard/core';
import type { Result } from '@driftguard/core';

import { NONZERO_TOLERANCE, prepare } from './input.js';
import type { PreparedCases } from './input.js';
import { bcaFit, bcaPFail, DEFAULT_B } from './methods/bootstrap-bca.js';
import type { BcaFit } from './methods/bootstrap-bca.js';
import { pairedT } from './methods/paired-t.js';
import type { IntervalFit } from './methods/paired-t.js';
import { tangoFit } from './methods/tango.js';
import { powerGuidance } from './power.js';
import { deriveSeedHex, ENGINE_VERSION } from './seed.js';
import type {
  InputClass,
  InputError,
  ItemAnalysis,
  MethodId,
  Outcome,
  ReasonCode,
} from './types.js';

export const ALPHA = 0.05;
/** The validated suite-size range (spec §11.3). Above the upper end the same method runs, flagged unvalidated. */
export const VALIDATED_RANGE: [number, number] = [20, 5000];

export interface ClassConfig {
  method: MethodId;
  /** N_MIN: fewer paired cases than this is always `inconclusive`. */
  nMin: number;
  /** Fewer paired cases with |d| > 1e-9 than this is `inconclusive` / degenerate_variance. */
  m: number;
}

/**
 * Production configuration per input class, as selected by the pre-registered simulation and adopted by the owner on
 * 2026-12-19 (spec §7.6, ADR 0014). Class A (binary, one repeat): B1, N_MIN 30. Class B (everything else): B1, N_MIN 300,
 * a documented product limit (suites below it are `inconclusive` with power guidance). `m` is 0: no m helped.
 */
export const CLASS_CONFIG: Readonly<Record<InputClass, ClassConfig>> = {
  A: { method: 'b1', nMin: 30, m: 0 },
  B: { method: 'b1', nMin: 300, m: 0 },
};

export interface AnalyzeOptions {
  /** Evaluate a specific method instead of the class's configured one (for the simulation and tests). */
  method?: MethodId;
}

/** Internal knobs, not exported from the package index (harness checks V4/G8 and tests). */
export interface InternalOptions extends AnalyzeOptions {
  B?: number;
  /** Replaces the derived bootstrap seed. NOT reachable from the public API. */
  seedHexOverride?: string;
  alpha?: number;
  nMin?: number;
  m?: number;
}

/** The BCa fits behind analysed items, so `combine` can compute Bonferroni limits (never serialised). */
const bcaFits = new WeakMap<ItemAnalysis, BcaFit>();
export function bcaFitOf(item: ItemAnalysis): BcaFit | undefined {
  return bcaFits.get(item);
}

export function classify(
  lo: number,
  hi: number,
  delta: number,
): { outcome: Outcome; reasonCode: ReasonCode } {
  if (lo > -delta) return { outcome: 'pass', reasonCode: 'ci_within_tolerance' };
  if (hi < -delta) return { outcome: 'fail', reasonCode: 'ci_below_tolerance' };
  return { outcome: 'inconclusive', reasonCode: 'ci_straddles_tolerance' };
}

/**
 * Analyses one metric (spec §2–§4, §10–§13): validates the input, pairs and sorts the cases, computes the interval
 * of the class's method, applies the guards, and attaches power guidance.
 */
export function analyze(
  input: unknown,
  options: AnalyzeOptions = {},
): Result<ItemAnalysis, InputError> {
  // Only `method` crosses the public boundary: no seed, B, alpha or guard override can be smuggled in at runtime.
  return analyzeInternal(input, options.method === undefined ? {} : { method: options.method });
}

export function analyzeInternal(
  input: unknown,
  options: InternalOptions = {},
): Result<ItemAnalysis, InputError> {
  const prepared = prepare(input);
  if (!prepared.ok) return prepared;
  const cases = prepared.value;
  const config = CLASS_CONFIG[cases.inputClass];
  const methodId = options.method ?? config.method;
  const alpha = options.alpha ?? ALPHA;
  const nMin = options.nMin ?? config.nMin;
  const m = options.m ?? config.m;
  const B = options.B ?? DEFAULT_B;
  if (methodId === 'tango' && cases.inputClass !== 'A') {
    return err({
      code: 'method_not_applicable',
      issues: [
        {
          path: 'method',
          message: 'Tango applies to Class A input only (binary, one repeat per case)',
        },
      ],
    });
  }

  const n = cases.n;
  const common = {
    ciLevel: 1 - 2 * alpha,
    nPaired: n,
    nBaselineOnly: cases.nBaselineOnly,
    nCandidateOnly: cases.nCandidateOnly,
    pairedFraction:
      n + cases.nBaselineOnly + cases.nCandidateOnly === 0
        ? 0
        : n / (n + cases.nBaselineOnly + cases.nCandidateOnly),
    tolerance: cases.delta,
    inputClass: cases.inputClass,
    validatedRange: [...VALIDATED_RANGE] as [number, number],
    engineVersion: ENGINE_VERSION,
  };
  const validated = alpha === ALPHA && n <= VALIDATED_RANGE[1];

  if (n < 2) {
    const reason: ReasonCode = 'insufficient_paired_cases';
    return ok({
      ...common,
      outcome: 'inconclusive',
      reasonCode: reason,
      estimate: n === 1 ? (cases.d[0] ?? 0) : 0,
      ciLow: Number.NEGATIVE_INFINITY,
      ciHigh: Number.POSITIVE_INFINITY,
      sdDiff: 0,
      method: { id: methodId, alpha },
      guard: { nMin, m, nNonzero: 0, degenerate: true },
      unguarded: { outcome: 'inconclusive', reasonCode: reason },
      validated,
      pFail: null,
      pFailUnstableReason: null,
      power: powerGuidance(cases, 0, alpha),
    });
  }

  let fit: IntervalFit;
  let bca: BcaFit | undefined;
  let seedHex: string | undefined;
  let pFail: number | null;
  let pFailUnstableReason: string | null = null;
  let unstableInterval: string | null = null;
  if (methodId === 'bca') {
    seedHex = options.seedHexOverride ?? deriveSeed(cases, 'bca', B);
    bca = bcaFit(cases.d, B, seedHex, alpha);
    fit = {
      estimate: bca.estimate,
      sd: bca.sd,
      lo: bca.lo,
      hi: bca.hi,
      pFail: Number.NaN,
      pPass: Number.NaN,
    };
    unstableInterval = bca.unstableReason;
    const p = bcaPFail(bca, cases.delta);
    pFail = p.p;
    pFailUnstableReason = p.unstableReason;
  } else if (methodId === 'tango') {
    fit = tangoFit(cases.d, cases.delta, alpha);
    pFail = fit.pFail;
  } else {
    fit = pairedT(cases.d, cases.delta, alpha);
    pFail = fit.pFail;
  }

  const unguarded = classify(fit.lo, fit.hi, cases.delta);
  let nNonzero = 0;
  let minD = Infinity;
  let maxD = -Infinity;
  for (let i = 0; i < n; i++) {
    const v = cases.d[i] ?? 0;
    if (Math.abs(v) > NONZERO_TOLERANCE) nNonzero++;
    if (v < minD) minD = v;
    if (v > maxD) maxD = v;
  }

  // Guards (spec §4, §11): only ever map to `inconclusive`, so they can never raise an error rate.
  const degenerate = maxD - minD <= NONZERO_TOLERANCE || unstableInterval !== null;
  let outcome: Outcome = unguarded.outcome;
  let reasonCode: ReasonCode = unguarded.reasonCode;
  if (n < nMin) {
    outcome = 'inconclusive';
    reasonCode = 'insufficient_paired_cases';
  } else if (degenerate || nNonzero < m) {
    outcome = 'inconclusive';
    reasonCode = 'degenerate_variance';
  }

  const item: ItemAnalysis = {
    ...common,
    outcome,
    reasonCode,
    estimate: fit.estimate,
    ciLow: fit.lo,
    ciHigh: fit.hi,
    sdDiff: fit.sd,
    method: {
      id: methodId,
      alpha,
      ...(bca === undefined || seedHex === undefined ? {} : { B, seedHex }),
    },
    guard: { nMin, m, nNonzero, degenerate },
    unguarded,
    validated,
    pFail,
    pFailUnstableReason,
    power: powerGuidance(cases, fit.sd, alpha),
  };
  if (bca !== undefined) bcaFits.set(item, bca);
  return ok(item);
}

function deriveSeed(cases: PreparedCases, method: string, B: number): string {
  return deriveSeedHex(
    method,
    B,
    cases.ids.map((caseId, i) => ({
      caseId,
      repeatsBaseline: cases.baselineRepeats[i] ?? 1,
      repeatsCandidate: cases.candidateRepeats[i] ?? 1,
    })),
  );
}
