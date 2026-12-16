import { must } from './must.js';

/** Pure helpers: percentiles and a few formatters. No I/O. */

/** Nearest-rank percentile (p in (0, 100]) of an unsorted sample. Throws on an empty sample. */
export function percentile(samples: readonly number[], p: number): number {
  if (samples.length === 0) throw new RangeError('percentile: empty sample');
  if (!(p > 0 && p <= 100)) throw new RangeError('percentile: p must be in (0, 100]');
  const sorted = [...samples].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length);
  return must(sorted[Math.min(sorted.length, Math.max(1, rank)) - 1], 'percentile element');
}

export interface Summary {
  n: number;
  min: number;
  p50: number;
  p95: number;
  p99: number;
  max: number;
}

export function summarize(samples: readonly number[]): Summary {
  return {
    n: samples.length,
    min: Math.min(...samples),
    p50: percentile(samples, 50),
    p95: percentile(samples, 95),
    p99: percentile(samples, 99),
    max: Math.max(...samples),
  };
}

export const fmtMs = (ms: number): string => (ms < 10 ? ms.toFixed(2) : ms.toFixed(1));

export function fmtSummary(s: Summary): string {
  return `n=${String(s.n)} min=${fmtMs(s.min)} p50=${fmtMs(s.p50)} p95=${fmtMs(s.p95)} p99=${fmtMs(s.p99)} max=${fmtMs(s.max)} ms`;
}
