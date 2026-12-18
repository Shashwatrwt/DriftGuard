/**
 * Data-generating mechanisms (docs/results/stats-hypotheses.md §3). Works at ATTEMPT level and aggregates exactly as
 * Q4 does (mean of the case's attempts and their count), so the engine sees the real Q5 shape and the attempt-level
 * comparators have data to misuse. Every random draw comes from an explicit seeded xoshiro128** stream.
 */
import { createHash } from 'node:crypto';

import { Xoshiro128 } from '../src/internal.js';

export type Scale = 'binary' | 'beta';
export type Shape =
  | 'base'
  | 'ceil'
  | 'zv50'
  | 'zv80'
  | 'sparse'
  | 'heavy'
  | 'het-lo'
  | 'het-hi'
  | 'rho-lo'
  | 'rho-hi'
  | 'mcar';

export const KAPPA = 6;
export const MCAR_DROP = 0.1;
const SPARSE_PI = 0.1;

export interface ShapeParams {
  mu: number;
  sTheta: number;
  sEps: number;
  zeroVariance: number;
  heavy: boolean;
  sparse: boolean;
  mcar: boolean;
}

export function shapeParams(shape: Shape): ShapeParams {
  const base: ShapeParams = {
    mu: 1.0,
    sTheta: 1.0,
    sEps: 0.5,
    zeroVariance: 0,
    heavy: false,
    sparse: false,
    mcar: false,
  };
  switch (shape) {
    case 'base':
      return base;
    case 'ceil':
      return { ...base, mu: 3.5 };
    case 'zv50':
      return { ...base, zeroVariance: 0.5 };
    case 'zv80':
      return { ...base, zeroVariance: 0.8 };
    case 'sparse':
      return { ...base, sparse: true, sEps: 0 };
    case 'heavy':
      return { ...base, heavy: true };
    case 'het-lo':
      return { ...base, sTheta: 0.5 };
    case 'het-hi':
      return { ...base, sTheta: 3.0 };
    case 'rho-lo':
      return { ...base, sEps: 1.5 };
    case 'rho-hi':
      return { ...base, sEps: 0.1 };
    case 'mcar':
      return { ...base, mcar: true };
  }
}

export const expit = (x: number): number => 1 / (1 + Math.exp(-x));

// ---------------------------------------------------------------- deterministic quadrature (same grid as the arithmetic script)
const GRID_STEP = 0.05;
const GRID_LIMIT = 8;
const GRID = (() => {
  const k = Math.round(GRID_LIMIT / GRID_STEP);
  const z: number[] = [];
  const w: number[] = [];
  for (let i = -k; i <= k; i++) {
    z.push(i * GRID_STEP);
    w.push(Math.exp(-0.5 * (i * GRID_STEP) ** 2) * 0.3989422804014327 * GRID_STEP);
  }
  const total = w.reduce((a, b) => a + b, 0);
  return { z, w: w.map((x) => x / total) };
})();

function eExpitNormal(m: number, s: number): number {
  let total = 0;
  for (let i = 0; i < GRID.z.length; i++)
    total += (GRID.w[i] ?? 0) * expit(m + s * (GRID.z[i] ?? 0));
  return total;
}

/** β with E[expit(θ + β + ε)] − E[expit(θ)] = target, θ ~ N(mu, sTheta²), ε ~ N(0, sEps²). */
export function solveBeta(mu: number, sTheta: number, sEps: number, target: number): number {
  const base = eExpitNormal(mu, sTheta);
  const sTotal = Math.sqrt(sTheta * sTheta + sEps * sEps);
  let lo = -6;
  let hi = 6;
  for (let i = 0; i < 80; i++) {
    const mid = 0.5 * (lo + hi);
    if (eExpitNormal(mu + mid, sTotal) - base < target) lo = mid;
    else hi = mid;
  }
  return 0.5 * (lo + hi);
}

export interface Moments {
  beta: number;
  eBaseline: number;
  eCandidate: number;
  sigmaD: number;
  correlation: number;
}

/** σ_d (SD of the per-case difference of r-repeat means), flip rate-free; port of the arithmetic script, base mechanism. */
export function baseMoments(
  mu: number,
  sTheta: number,
  sEps: number,
  target: number,
  wWithin: number,
  r: number,
): Moments {
  const beta = solveBeta(mu, sTheta, sEps, target);
  const epsGrid = GRID.z.filter((_, i) => i % 2 === 0);
  const epsW = GRID.w.filter((_, i) => i % 2 === 0).map((x) => x * 2);
  let tw = 0;
  let mb = 0;
  let mc = 0;
  const pts: { w: number; b: number; c: number }[] = [];
  for (let i = 0; i < GRID.z.length; i++) {
    const theta = mu + sTheta * (GRID.z[i] ?? 0);
    const b = expit(theta);
    for (let j = 0; j < epsGrid.length; j++) {
      const w = (GRID.w[i] ?? 0) * (epsW[j] ?? 0);
      const c = expit(theta + beta + sEps * (epsGrid[j] ?? 0));
      pts.push({ w, b, c });
      tw += w;
    }
  }
  for (const p of pts) {
    p.w /= tw;
    mb += p.w * p.b;
    mc += p.w * p.c;
  }
  const dMean = mc - mb;
  let varBetween = 0;
  let within = 0;
  let varB = 0;
  let varC = 0;
  let cov = 0;
  let wb = 0;
  let wc = 0;
  for (const p of pts) {
    varBetween += p.w * (p.c - p.b - dMean) ** 2;
    within += p.w * (p.b * (1 - p.b) + p.c * (1 - p.c));
    varB += p.w * (p.b - mb) ** 2;
    varC += p.w * (p.c - mc) ** 2;
    cov += p.w * (p.b - mb) * (p.c - mc);
    wb += p.w * p.b * (1 - p.b);
    wc += p.w * p.c * (1 - p.c);
  }
  const totB = varB + (wb * wWithin) / r;
  const totC = varC + (wc * wWithin) / r;
  return {
    beta,
    eBaseline: mb,
    eCandidate: mc,
    sigmaD: Math.sqrt(varBetween + (within * wWithin) / r),
    correlation: cov / Math.sqrt(totB * totC),
  };
}

// ---------------------------------------------------------------- calibration
export interface Calibration {
  /** Shift on the logit scale for the candidate (0 for the sparse mechanism). */
  beta: number;
  /** Sparse mechanism: share by which an affected case's success probability is cut. */
  gamma: number;
  feasible: boolean;
  /** The target Δ the mechanism was calibrated to. */
  target: number;
  /** Population σ_d for the base mechanism (used by criterion C5/C5b), else null. */
  sigmaD: number | null;
}

/** Fixed-seed Monte Carlo sample for the heavy-tailed mechanism (2·10⁶ draws; reported error ≤ 5·10⁻⁴). */
const HEAVY_SAMPLES = 2_000_000;
let heavyCache: { theta: Float64Array; eps: Float64Array } | null = null;

function heavySample(p: ShapeParams): { theta: Float64Array; eps: Float64Array } {
  if (heavyCache !== null) return heavyCache;
  const rng = Xoshiro128.fromHex(
    createHash('sha256').update('stats-sim heavy calibration sample').digest('hex'),
  );
  const theta = new Float64Array(HEAVY_SAMPLES);
  const eps = new Float64Array(HEAVY_SAMPLES);
  for (let i = 0; i < HEAVY_SAMPLES; i++) {
    theta[i] = p.mu + p.sTheta * normal(rng);
    eps[i] = p.sEps * studentT3Unit(rng);
  }
  heavyCache = { theta, eps };
  return heavyCache;
}

export function calibrate(shape: Shape, scale: Scale, r: number, target: number): Calibration {
  const p = shapeParams(shape);
  const stochasticShare = 1 - p.zeroVariance;
  if (p.sparse) {
    const eb = eExpitNormal(p.mu, p.sTheta);
    const gamma = target === 0 ? 0 : -target / (SPARSE_PI * eb);
    return { beta: 0, gamma, feasible: gamma >= 0 && gamma <= 1, target, sigmaD: null };
  }
  const stochasticTarget = target / stochasticShare;
  if (p.heavy) {
    const { theta, eps } = heavySample(p);
    let eb = 0;
    for (const t of theta) eb += expit(t);
    eb /= theta.length;
    let lo = -6;
    let hi = 6;
    for (let k = 0; k < 40; k++) {
      const mid = 0.5 * (lo + hi);
      let ec = 0;
      for (let i = 0; i < theta.length; i++) ec += expit((theta[i] ?? 0) + mid + (eps[i] ?? 0));
      if (ec / theta.length - eb < stochasticTarget) lo = mid;
      else hi = mid;
    }
    return { beta: 0.5 * (lo + hi), gamma: 0, feasible: true, target, sigmaD: null };
  }
  const beta = solveBeta(p.mu, p.sTheta, p.sEps, stochasticTarget);
  const isBase = shape === 'base';
  const sigmaD = isBase
    ? baseMoments(p.mu, p.sTheta, p.sEps, target, scale === 'binary' ? 1 : 1 / (KAPPA + 1), r)
        .sigmaD
    : null;
  return { beta, gamma: 0, feasible: true, target, sigmaD };
}

// ---------------------------------------------------------------- random variates
export function normal(rng: Xoshiro128): number {
  const u1 = 1 - rng.nextFloat();
  const u2 = rng.nextFloat();
  return Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * u2);
}

/** Student t with 3 d.f., scaled to unit variance (variance of t3 is 3). */
function studentT3Unit(rng: Xoshiro128): number {
  const z = normal(rng);
  const chi = normal(rng) ** 2 + normal(rng) ** 2 + normal(rng) ** 2;
  return z / Math.sqrt(chi / 3) / Math.sqrt(3);
}

/** Gamma(shape, 1), Marsaglia and Tsang (2000); shape < 1 by the boost U^{1/shape}. */
export function gamma(rng: Xoshiro128, shape: number): number {
  if (shape < 1) return gamma(rng, shape + 1) * Math.pow(rng.nextFloat(), 1 / shape);
  const d = shape - 1 / 3;
  const c = 1 / Math.sqrt(9 * d);
  for (;;) {
    const x = normal(rng);
    const v = (1 + c * x) ** 3;
    if (v <= 0) continue;
    const u = rng.nextFloat();
    if (Math.log(1 - u) < 0.5 * x * x + d - d * v + d * Math.log(v)) return d * v;
  }
}

function betaVariate(rng: Xoshiro128, p: number): number {
  const q = Math.min(1 - 1e-6, Math.max(1e-6, p));
  const x = gamma(rng, q * KAPPA);
  const y = gamma(rng, (1 - q) * KAPPA);
  return x + y === 0 ? q : x / (x + y);
}

// ---------------------------------------------------------------- one replicate
export interface CaseSide {
  mean: number;
  nRepeats: number;
}
export interface ReplicateCase {
  caseId: string;
  baseline: CaseSide | null;
  candidate: CaseSide | null;
  /** Attempt-level sums for the attempt-level comparators (kept ONLY here, never given to the engine). */
  attempts: { nb: number; sb: number; qb: number; nc: number; sc: number; qc: number };
}
export interface Replicate {
  cases: ReplicateCase[];
}

export function dataSeed(master: string, cellId: string, rep: number, tag: string): string {
  return createHash('sha256')
    .update(`${master}|${cellId}|${String(rep)}|${tag}`)
    .digest('hex');
}

function attempt(rng: Xoshiro128, scale: Scale, p: number): number {
  return scale === 'binary' ? (rng.nextFloat() < p ? 1 : 0) : betaVariate(rng, p);
}

/** Draws the attempts of one side of one case, applying MCAR dropping when asked. */
function side(
  rng: Xoshiro128,
  scale: Scale,
  p: number,
  r: number,
  drop: boolean,
): { n: number; sum: number; sq: number } {
  let n = 0;
  let sum = 0;
  let sq = 0;
  for (let k = 0; k < r; k++) {
    const x = attempt(rng, scale, p);
    if (drop && rng.nextFloat() < MCAR_DROP) continue;
    n++;
    sum += x;
    sq += x * x;
  }
  return { n, sum, sq };
}

export function generateReplicate(
  rng: Xoshiro128,
  idPrefix: string,
  shape: Shape,
  scale: Scale,
  n: number,
  r: number,
  cal: Calibration,
): Replicate {
  const p = shapeParams(shape);
  const cases: ReplicateCase[] = [];
  for (let i = 0; i < n; i++) {
    let pb: number;
    let pc: number;
    if (p.zeroVariance > 0 && rng.nextFloat() < p.zeroVariance) {
      pb = 1;
      pc = 1;
    } else {
      const theta = p.mu + p.sTheta * normal(rng);
      pb = expit(theta);
      if (p.sparse) pc = rng.nextFloat() < SPARSE_PI ? pb * (1 - cal.gamma) : pb;
      else pc = expit(theta + cal.beta + p.sEps * (p.heavy ? studentT3Unit(rng) : normal(rng)));
    }
    const b = side(rng, scale, pb, r, p.mcar);
    const c = side(rng, scale, pc, r, p.mcar);
    // A case with no observation on either side has no scored row, so a full outer join of scored rows (the real Q5)
    // never returns it; the engine rejects it as invalid input. Omit it here. The random stream is consumed before
    // this point, so every other case, id and draw is unchanged. (Stage 1 crash, docs/results/stats-run-plan.md §2b.)
    if (b.n === 0 && c.n === 0) continue;
    cases.push({
      caseId: `${idPrefix}:${String(i)}`,
      baseline: b.n === 0 ? null : { mean: b.sum / b.n, nRepeats: b.n },
      candidate: c.n === 0 ? null : { mean: c.sum / c.n, nRepeats: c.n },
      attempts: { nb: b.n, sb: b.sum, qb: b.sq, nc: c.n, sc: c.sum, qc: c.sq },
    });
  }
  return { cases };
}

// ---------------------------------------------------------------- G5: one baseline run, K independent candidate agents
export interface SharedBaseline {
  caseIds: string[];
  baseline: CaseSide[];
  /** candidates[k][i]: the k-th candidate agent's run on case i. */
  candidates: CaseSide[][];
}

/**
 * Base mechanism only. The baseline attempts are drawn once; each of the K candidates has its own case-level shock ε
 * and its own attempts, so the K comparisons share exactly the baseline run (OQ14: shared baseline noise).
 */
export function generateSharedBaseline(
  rng: Xoshiro128,
  idPrefix: string,
  scale: Scale,
  n: number,
  r: number,
  K: number,
  cal: Calibration,
): SharedBaseline {
  const p = shapeParams('base');
  const caseIds: string[] = [];
  const baseline: CaseSide[] = [];
  const candidates: CaseSide[][] = Array.from({ length: K }, () => []);
  for (let i = 0; i < n; i++) {
    const theta = p.mu + p.sTheta * normal(rng);
    const pb = expit(theta);
    const b = side(rng, scale, pb, r, false);
    caseIds.push(`${idPrefix}:${String(i)}`);
    baseline.push({ mean: b.sum / b.n, nRepeats: b.n });
    for (const candidate of candidates) {
      const c = side(rng, scale, expit(theta + cal.beta + p.sEps * normal(rng)), r, false);
      candidate.push({ mean: c.sum / c.n, nRepeats: c.n });
    }
  }
  return { caseIds, baseline, candidates };
}

// ---------------------------------------------------------------- G6: K metrics on one suite (binary, equal repeats)
export interface MultiMetric {
  caseIds: string[];
  /** metrics[k] = { baseline[i], candidate[i] }. */
  metrics: { baseline: CaseSide[]; candidate: CaseSide[] }[];
}

/** Metric intercepts spread around the base difficulty so the K metrics are not identical. */
export const metricIntercept = (k: number, K: number): number => (k - (K - 1) / 2) * 0.3;

/**
 * `rhoMetric` is the share of the candidate's case-level shock that all metrics have in common: the case-level
 * differences of different metrics are correlated through it and through the shared case difficulty.
 */
export function generateMultiMetric(
  rng: Xoshiro128,
  idPrefix: string,
  n: number,
  r: number,
  betas: readonly number[],
  rhoMetric: number,
): MultiMetric {
  const K = betas.length;
  const p = shapeParams('base');
  const caseIds: string[] = [];
  const metrics = Array.from({ length: K }, () => ({
    baseline: [] as CaseSide[],
    candidate: [] as CaseSide[],
  }));
  for (let i = 0; i < n; i++) {
    const theta = p.mu + p.sTheta * normal(rng);
    const shared = normal(rng);
    caseIds.push(`${idPrefix}:${String(i)}`);
    metrics.forEach((metric, k) => {
      const a = metricIntercept(k, K);
      const shock =
        p.sEps * (Math.sqrt(rhoMetric) * shared + Math.sqrt(1 - rhoMetric) * normal(rng));
      const b = side(rng, 'binary', expit(theta + a), r, false);
      const c = side(rng, 'binary', expit(theta + a + (betas[k] ?? 0) + shock), r, false);
      metric.baseline.push({ mean: b.sum / b.n, nRepeats: b.n });
      metric.candidate.push({ mean: c.sum / c.n, nRepeats: c.n });
    });
  }
  return { caseIds, metrics };
}
