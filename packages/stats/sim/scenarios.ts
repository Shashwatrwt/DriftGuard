/**
 * The pre-registered cell grid (docs/results/stats-hypotheses.md §3, groups G1–G8) and the CI smoke tier.
 * Pure data: no randomness, no I/O. Cell ids are stable strings; the replicate case ids are derived from them.
 */
import type { MethodKey } from './comparators.js';
import type { Scale, Shape } from './dgm.js';

export type Group = 'G1G2' | 'G3' | 'G4' | 'G5' | 'G6' | 'G7' | 'G8' | 'SMOKE';
export type Kind = 'standard' | 'shared' | 'multi' | 'bsize' | 'spot';

export interface CellSpec {
  id: string;
  group: Group;
  kind: Kind;
  shape: Shape;
  scale: Scale;
  n: number;
  r: number;
  delta: number;
  /** Δ / δ: 0 (A/A), −1 (margin), or a power-curve point. */
  deltaRatio: number;
  S: number;
  /** Bootstrap size of the BCa runs (4000 in production). */
  B: number;
  methods: readonly MethodKey[];
  /** Class A (binary, r = 1, no missing data): Tango applies. */
  classA: boolean;
  /** A validity cell: Δ ∈ {0, −δ} in G1–G4 (hypotheses §5). */
  validity: boolean;
  // kind-specific
  K?: number;
  rhoMetric?: number;
  situation?: 'all-margin' | 'one-margin';
  nCandidates?: number;
  /** G8 compares B = 4000 with this B on the same data. */
  bCompare?: number;
  /** BCa is run on the first `bcaReps` replicates only (G7: 200 of 500). */
  bcaReps?: number;
  /** Harness check V4: also run BCa with an independently salted seed on the same data. */
  v4?: boolean;
}

export const MASTER = 'stats-sim-v1';
export const DELTA = 0.05;
const NS = [20, 30, 100, 300, 1000, 5000] as const;
const RATIOS = [0, -0.5, -1, -1.5, -2, -3] as const;
const STRESS_SHAPES: readonly Shape[] = [
  'ceil',
  'zv50',
  'zv80',
  'sparse',
  'heavy',
  'het-lo',
  'het-hi',
  'rho-lo',
  'rho-hi',
  'mcar',
];

/** S per cell from n (hypotheses §9). */
export function simulationsFor(n: number): number {
  if (n <= 300) return 10_000;
  if (n <= 1000) return 4_000;
  return 2_000;
}

const FULL: readonly MethodKey[] = ['b0', 'b1', 'bca', 'pct', 'signflip', 'bpr', 'bpr2', 'b2'];
const FULL_A: readonly MethodKey[] = [...FULL, 'tango'];

function fmt(x: number): string {
  return String(x).replace('-', 'm').replace('.', 'p');
}

function standard(
  group: Group,
  shape: Shape,
  scale: Scale,
  n: number,
  r: number,
  deltaRatio: number,
  delta: number,
  S = simulationsFor(n),
): CellSpec {
  const classA = scale === 'binary' && r === 1 && shape !== 'mcar';
  return {
    id: `${group}:${shape}:${scale}:n${String(n)}:r${String(r)}:d${fmt(deltaRatio)}:e${fmt(delta)}`,
    group,
    kind: 'standard',
    shape,
    scale,
    n,
    r,
    delta,
    deltaRatio,
    S,
    B: 4000,
    methods: classA ? FULL_A : FULL,
    classA,
    validity: deltaRatio === 0 || deltaRatio === -1,
  };
}

export function fullGrid(): CellSpec[] {
  const cells: CellSpec[] = [];
  // G1 + G2
  for (const scale of ['binary', 'beta'] as const)
    for (const n of NS)
      for (const r of [1, 3, 5])
        for (const ratio of RATIOS) cells.push(standard('G1G2', 'base', scale, n, r, ratio, DELTA));
  // G3
  for (const scale of ['binary', 'beta'] as const)
    for (const shape of STRESS_SHAPES)
      for (const n of [20, 30, 100, 300])
        for (const ratio of [0, -1]) cells.push(standard('G3', shape, scale, n, 3, ratio, DELTA));
  for (const shape of STRESS_SHAPES.filter((s) => s !== 'mcar'))
    for (const n of [20, 30, 100, 300])
      for (const ratio of [0, -1]) cells.push(standard('G3', shape, 'binary', n, 1, ratio, DELTA));
  // G4
  for (const delta of [0.02, 0.03, 0.1])
    for (const scale of ['binary', 'beta'] as const)
      for (const n of [30, 100, 300])
        for (const ratio of [0, -1]) cells.push(standard('G4', 'base', scale, n, 3, ratio, delta));
  // G5: one baseline against 20 independent candidates, 2000 baselines
  for (const scale of ['binary', 'beta'] as const)
    for (const ratio of [0, -1])
      cells.push({
        id: `G5:base:${scale}:n100:r3:d${fmt(ratio)}`,
        group: 'G5',
        kind: 'shared',
        shape: 'base',
        scale,
        n: 100,
        r: 3,
        delta: DELTA,
        deltaRatio: ratio,
        S: 2000,
        B: 4000,
        methods: ['b1', 'bca'],
        classA: false,
        validity: false,
        nCandidates: 20,
      });
  // G6: K metrics on one suite (binary, r = 3)
  for (const K of [2, 5])
    for (const rhoMetric of [0, 0.8])
      for (const n of [30, 100, 300])
        for (const situation of ['all-margin', 'one-margin'] as const)
          cells.push({
            id: `G6:K${String(K)}:rho${fmt(rhoMetric)}:n${String(n)}:${situation}`,
            group: 'G6',
            kind: 'multi',
            shape: 'base',
            scale: 'binary',
            n,
            r: 3,
            delta: DELTA,
            deltaRatio: -1,
            S: 4000,
            B: 4000,
            methods: ['b1', 'bca'],
            classA: false,
            validity: false,
            K,
            rhoMetric,
            situation,
          });
  // G7: beyond the validated range
  for (const scale of ['binary', 'beta'] as const)
    for (const ratio of [0, -1])
      cells.push({
        ...standard('G7', 'base', scale, 20_000, 3, ratio, DELTA, 500),
        kind: 'spot',
        methods: ['b1', 'bca'],
        validity: false,
      });
  // G8: B = 20000 against B = 4000 on the same data
  for (const scale of ['binary', 'beta'] as const)
    for (const n of [30, 100])
      for (const ratio of [0, -1])
        cells.push({
          ...standard('G8', 'base', scale, n, 3, ratio, DELTA, 2000),
          kind: 'bsize',
          methods: ['b1', 'bca'],
          validity: false,
          bCompare: 20_000,
        });
  // V4 cells: production seed vs independently salted seed, on the same data (hypotheses §7).
  const v4Ids = new Set([
    standard('G1G2', 'base', 'binary', 100, 3, -1, DELTA).id,
    standard('G1G2', 'base', 'beta', 100, 3, 0, DELTA).id,
    standard('G1G2', 'base', 'binary', 300, 3, -1, DELTA).id,
  ]);
  return cells.map((c) => {
    if (v4Ids.has(c.id)) return { ...c, v4: true };
    if (c.group === 'G7') return { ...c, bcaReps: 200 };
    return c;
  });
}

/**
 * OPTION, not pre-registered: fewer replicates for the power-curve cells (G1/G2 cells with Δ ∉ {0, −δ}). No criterion
 * C1–C10 reads them (C1–C3, C5, C6 use Δ = 0 and Δ = −δ only), so this lowers the precision of the power curves, not
 * of any validity result. Needs the owner's approval before use (hypotheses §9 fixes S for these cells).
 */
export function leanPowerCurves(cells: readonly CellSpec[]): CellSpec[] {
  return cells.map((c) =>
    c.group === 'G1G2' && !c.validity ? { ...c, S: Math.min(c.S, c.n >= 5000 ? 1000 : 2000) } : c,
  );
}

/** The pre-registered runtime fallback (hypotheses §8): S halved for bootstrap cells with 1000 ≤ n < 20,000. */
export function halveLarge(cells: readonly CellSpec[]): CellSpec[] {
  return cells.map((c) => (c.n >= 1000 && c.n < 20_000 ? { ...c, S: Math.floor(c.S / 2) } : c));
}

/**
 * The two declared stages of the full run (owner's decision 2, 2026-12-17, recorded in docs/results/stats-run-plan.md).
 * Stage 1: every cell with n ≤ 300 at the pre-registered S. Stage 2: every cell with n > 300, with the pre-registered
 * fallback (halved S at n = 1000 and 5000) and the power-curve cap. The only cells with n > 300 that are neither at
 * n = 1000 nor n = 5000 are the four informational G7 cells (n = 20,000), which the declaration did not mention; they
 * are placed in Stage 2 at their pre-registered S (500, BCa on 200).
 */
export function stageGrid(stage: 1 | 2): CellSpec[] {
  const full = fullGrid();
  if (stage === 1) return full.filter((c) => c.n <= 300);
  return leanPowerCurves(halveLarge(full.filter((c) => c.n > 300)));
}

/** CI smoke tier (spec §12): four cells, S = 200. It checks for breakage and fingerprints the output; it validates nothing. */
export function smokeGrid(): CellSpec[] {
  const make = (scale: Scale, r: number, ratio: number): CellSpec => ({
    ...standard('SMOKE', 'base', scale, 100, r, ratio, DELTA, 200),
    validity: false,
  });
  return [make('binary', 5, -1), make('binary', 3, -1), make('beta', 3, 0), make('binary', 1, 0)];
}

/** One cell per size class, for the timing pilot. */
export function timingGrid(): CellSpec[] {
  const pick = (n: number, S: number): CellSpec => ({
    ...standard('G1G2', 'base', 'binary', n, 3, -1, DELTA, S),
    validity: true,
  });
  const first = (group: Group, small: Partial<CellSpec>): CellSpec => {
    const cell = fullGrid().find(
      (c) =>
        c.group === group &&
        (small.n === undefined || c.n === small.n) &&
        (small.K === undefined || c.K === small.K) &&
        c.scale === 'binary' &&
        c.deltaRatio === -1,
    );
    if (cell === undefined) throw new Error(`no ${group} cell for the timing tier`);
    return { ...cell, ...small };
  };
  return [
    pick(30, 100),
    pick(100, 100),
    pick(300, 100),
    pick(1000, 40),
    pick(5000, 20),
    first('G5', { S: 5 }),
    first('G6', { S: 4, K: 5, n: 300 }),
    first('G7', { S: 3, bcaReps: 3 }),
    first('G8', { S: 5, n: 100 }),
  ];
}
