/**
 * Runtime projection for the full grid from the timing pilot (hypotheses §8, "Runtime fallback"). Pure arithmetic on
 * measured per-replicate costs: standard cells interpolate log-linearly in n between the five timed sizes; G5–G8 scale
 * the one timed cell of their group. It is an estimate (single machine, inline worker) and is reported as such.
 */
import type { CellSpec } from './scenarios.js';

export interface Timing {
  spec: CellSpec;
  /** Wall milliseconds of the whole timed cell. */
  ms: number;
}

export interface Projection {
  cpuSeconds: number;
  wallHours: number;
  byGroup: Record<string, number>;
}

function perRep(t: Timing): number {
  return t.ms / t.spec.S;
}

export function projectRuntime(
  timings: readonly Timing[],
  cells: readonly CellSpec[],
  workers: number,
  halveLarge: boolean,
): Projection {
  const standard = timings
    .filter((t) => t.spec.group === 'G1G2')
    .map((t) => ({ n: t.spec.n, ms: perRep(t) }))
    .sort((a, b) => a.n - b.n);
  const at = (n: number): number => {
    const first = standard[0];
    const last = standard[standard.length - 1];
    if (first === undefined || last === undefined) throw new Error('timing tier lacks G1G2 cells');
    if (n <= first.n) return first.ms * (n / first.n) ** 0.5;
    if (n >= last.n) return last.ms * (n / last.n);
    for (let i = 1; i < standard.length; i++) {
      const lo = standard[i - 1];
      const hi = standard[i];
      if (lo === undefined || hi === undefined || n > hi.n) continue;
      const w = (Math.log(n) - Math.log(lo.n)) / (Math.log(hi.n) - Math.log(lo.n));
      return Math.exp(Math.log(lo.ms) * (1 - w) + Math.log(hi.ms) * w);
    }
    return last.ms;
  };
  const group = (g: string): Timing => {
    const t = timings.find((x) => x.spec.group === g);
    if (t === undefined) throw new Error(`timing tier lacks a ${g} cell`);
    return t;
  };
  const g5 = perRep(group('G5'));
  const g6 = group('G6');
  const g7 = perRep(group('G7'));
  const g8 = group('G8');

  const byGroup: Record<string, number> = {};
  for (const c of cells) {
    const S = halveLarge && c.n >= 1000 && c.n < 20_000 ? Math.floor(c.S / 2) : c.S;
    let ms: number;
    switch (c.kind) {
      case 'shared':
        ms = g5;
        break;
      case 'multi':
        ms = perRep(g6) * ((c.K ?? 2) / (g6.spec.K ?? 5)) * (at(c.n) / at(g6.spec.n));
        break;
      case 'spot':
        ms = g7 * (c.n / 20_000);
        break;
      case 'bsize':
        ms = perRep(g8) * (at(c.n) / at(g8.spec.n));
        break;
      case 'standard':
        ms = at(c.n);
    }
    byGroup[c.group] = (byGroup[c.group] ?? 0) + (S * ms) / 1000;
  }
  const cpuSeconds = Object.values(byGroup).reduce((a, b) => a + b, 0);
  return { cpuSeconds, wallHours: cpuSeconds / workers / 3600, byGroup };
}
