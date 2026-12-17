export type Outcome = 'pass' | 'fail' | 'inconclusive';

export type ReasonCode =
  | 'ci_within_tolerance'
  | 'ci_below_tolerance'
  | 'ci_straddles_tolerance'
  | 'insufficient_paired_cases'
  | 'degenerate_variance'
  | 'multiplicity_unconfirmed_fail';

export type Scale = 'binary' | 'continuous';
/** Class A: binary scale and one repeat on every paired case. Class B: everything else (spec §2). */
export type InputClass = 'A' | 'B';
export type MethodId = 'b1' | 'bca' | 'tango';

export interface InputIssue {
  path: string;
  message: string;
}
export interface InputError {
  code: 'invalid_input' | 'method_not_applicable';
  issues: InputIssue[];
}

export interface PowerGuidance {
  /** Target power the figures below are computed for (default 0.8). */
  targetPower: number;
  sdDiff: number;
  /** Fraction of paired cases with |d| > 1e-9. For binary r = 1 this is the flip rate. */
  changeRate: number;
  nNonzero: number;
  /** Smallest delta an A/A suite of this size passes with the target power; null when sd is 0. */
  certifiableDelta: number | null;
  /** Smallest true regression called `fail` with the target power at the configured delta. */
  mde: number | null;
  /** Cases for the target power to pass at Delta = 0 at the configured delta. */
  nNeeded: number | null;
  /** The same with an approximate upper bound on sigma (spec §10). */
  nNeededConservative: number | null;
  /** Binary scores with every nRepeats ≥ 2 only (spec §10); otherwise `estimable: false`. */
  varianceSplit:
    | { estimable: false }
    | {
        estimable: true;
        tauSq: number;
        withinSq: number;
        meanRepeats: number;
        /** nNeeded when each case gets r' repeats; r' = Infinity is the floor set by between-case spread. */
        nNeededByRepeats: { repeats: number; nNeeded: number | null }[];
      };
}

export interface ItemAnalysis {
  outcome: Outcome;
  reasonCode: ReasonCode;
  /** Mean paired difference, candidate minus baseline. */
  estimate: number;
  ciLow: number;
  ciHigh: number;
  /** 1 − 2·alpha. */
  ciLevel: number;
  sdDiff: number;
  nPaired: number;
  nBaselineOnly: number;
  nCandidateOnly: number;
  pairedFraction: number;
  /** The margin delta. */
  tolerance: number;
  inputClass: InputClass;
  method: { id: MethodId; B?: number; seedHex?: string; alpha: number };
  /**
   * `degenerate` is the not-tunable part of the guard: every difference equal (R-DEG), or an unusable BCa interval.
   * Raw guard inputs are exposed so the simulation can apply any (N_MIN, m) after the fact.
   */
  guard: { nMin: number; m: number; nNonzero: number; degenerate: boolean };
  /** Outcome from the interval alone, before N_MIN, m, the zero-variance rule and the BCa stability rule. */
  unguarded: { outcome: Outcome; reasonCode: ReasonCode };
  validated: boolean;
  validatedRange: [number, number];
  /** One-sided p-value for H0_fail (Delta ≥ −delta), used by Holm; null when unavailable or unstable. */
  pFail: number | null;
  /** Why pFail is null for a method that normally has one (BCa inversion instability), else null. */
  pFailUnstableReason: string | null;
  power: PowerGuidance;
  engineVersion: string;
}

export interface CombineResult {
  outcome: Outcome;
  items: ItemAnalysis[];
  multiplicity: 'holm' | 'bonferroni_fallback' | 'none';
  /** Why the Bonferroni fallback was used, when it was. */
  fallbackReason: string | null;
}
