import { erfc } from './special.js';

const SQRT_2 = Math.SQRT2;
const INV_SQRT_2PI = 0.3989422804014327;

/** Standard normal density. */
export function normalPdf(x: number): number {
  return INV_SQRT_2PI * Math.exp(-0.5 * x * x);
}

/** Standard normal CDF Φ(x), accurate in both tails. */
export function normalCdf(x: number): number {
  return 0.5 * erfc(-x / SQRT_2);
}

/**
 * Standard normal quantile Φ⁻¹(p) for 0 < p < 1 (±Infinity at the ends). Starts from the Abramowitz and Stegun
 * 26.2.23 rational approximation (|error| < 4.5e-4) and polishes with Halley steps on Φ, which reaches full
 * double precision in 3 to 4 steps. Deterministic: a fixed number of steps.
 */
export function normalQuantile(p: number): number {
  if (Number.isNaN(p) || p < 0 || p > 1)
    throw new RangeError('normalQuantile: p must be in [0, 1]');
  if (p === 0) return -Infinity;
  if (p === 1) return Infinity;
  if (p === 0.5) return 0;
  if (p > 0.5) return -normalQuantile(1 - p);
  // p < 0.5: lower tail, where Φ is evaluated without cancellation.
  const t = Math.sqrt(-2 * Math.log(p));
  let x = -(
    t -
    (2.515517 + 0.802853 * t + 0.010328 * t * t) /
      (1 + 1.432788 * t + 0.189269 * t * t + 0.001308 * t * t * t)
  );
  for (let i = 0; i < 5; i++) {
    const f = normalCdf(x) - p;
    const pdf = normalPdf(x);
    if (pdf === 0) break;
    x -= f / (pdf + (x * f) / 2);
  }
  return x;
}
