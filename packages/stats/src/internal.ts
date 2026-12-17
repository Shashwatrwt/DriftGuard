/**
 * Internals for the simulation harness and the tests. NOT exported from `index.ts` (a test asserts that): the public
 * API has no seed override, no B override and no way to change the guards.
 */
export { analyzeInternal, bcaFitOf, classify } from './analyze.js';
export type { InternalOptions } from './analyze.js';
export { normalCdf, normalPdf, normalQuantile } from './distributions/normal.js';
export { betaIncomplete, erfc, lnGamma } from './distributions/special.js';
export {
  T_QUANTILE_MEMO_MAX,
  tCdf,
  tQuantile,
  tQuantileMemoSize,
  tSurvival,
} from './distributions/t.js';
export { prepare } from './input.js';
export type { PreparedCases } from './input.js';
export {
  bcaFit,
  bcaPFail,
  bcaUpperLimit,
  bootstrapMeans,
  cdfType7,
  DEFAULT_B,
  quantileType7,
} from './methods/bootstrap-bca.js';
export type { BcaFit } from './methods/bootstrap-bca.js';
export { mean, pairedT, sampleSd, sum } from './methods/paired-t.js';
export type { IntervalFit } from './methods/paired-t.js';
export { signFlip } from './methods/sign-flip.js';
export { restrictedQ, tangoFit, tangoScore } from './methods/tango.js';
export { powerGuidance } from './power.js';
export { FALLBACK_STATE, stateFromHex, Xoshiro128 } from './rng.js';
export { deriveSeedHex, saltSeedHex } from './seed.js';
