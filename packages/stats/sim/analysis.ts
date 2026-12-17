/**
 * Pure analysis of the raw simulation output: rates with Monte Carlo standard errors, the criteria C1–C3 for any
 * (method, N, m), and the sequential selection procedure of spec §7. No I/O; the report and the tests use it.
 */
import type { CellResult, GuardCounts, MethodAgg } from './cell.js';
import type { MethodKey } from './comparators.js';

export const N_GRID = [20, 30, 100, 300, 1000, 5000] as const;
export const M_GRID = [0, 5, 10, 20] as const;
export type InputClassId = 'A' | 'B';

/** Methods the selection procedure may choose from; the others are comparators (spec §6). */
export const SELECTABLE: Record<InputClassId, readonly MethodKey[]> = {
  A: ['b1', 'bca', 'tango'],
  B: ['b1', 'bca'],
};
/** Tie-break order of spec §7.3: B1 > M1 > M2a > M2b. */
const SIMPLICITY: readonly MethodKey[] = ['b1', 'bca', 'tango', 'signflip'];

export const mcse = (p: number, n: number): number =>
  n > 0 ? Math.sqrt((p * (1 - p)) / n) : Number.NaN;

export interface Rate {
  p: number;
  se: number;
}
export const rate = (count: number, n: number): Rate => {
  const p = n > 0 ? count / n : Number.NaN;
  return { p, se: mcse(p, n) };
};

export function parseRun(text: string): CellResult[] {
  const out: CellResult[] = [];
  for (const line of text.split('\n')) {
    if (line.length === 0) continue;
    const row = JSON.parse(line) as { type?: string } & CellResult;
    if (row.type === 'header') continue;
    out.push(row);
  }
  return out;
}

export const classOf = (c: CellResult): InputClassId => (c.spec.classA ? 'A' : 'B');
export const isValidityCell = (c: CellResult): boolean =>
  c.status === 'ok' &&
  c.spec.validity &&
  (c.spec.group === 'G1G2' || c.spec.group === 'G3' || c.spec.group === 'G4');

export function guardCounts(
  c: CellResult,
  method: MethodKey,
  m: number,
): { agg: MethodAgg; g: GuardCounts } | null {
  const agg = c.methods[method];
  const g = agg?.byM[String(m)];
  return agg === undefined || g === undefined ? null : { agg, g };
}

export interface CellRates {
  pass: Rate;
  fail: Rate;
  inc: Rate;
  guardIn: number;
  coverage: Rate;
  missHi: Rate;
  missLo: Rate;
  coverageAll: Rate;
}

export function cellRates(c: CellResult, method: MethodKey, m: number): CellRates | null {
  const x = guardCounts(c, method, m);
  if (x === null) return null;
  const S = x.agg.reps;
  return {
    pass: rate(x.g.pass, S),
    fail: rate(x.g.fail, S),
    inc: rate(x.g.inc, S),
    guardIn: x.g.guardIn,
    coverage: rate(x.g.cover, x.g.guardIn),
    missHi: rate(x.g.missHi, x.g.guardIn),
    missLo: rate(x.g.missLo, x.g.guardIn),
    coverageAll: rate(x.agg.all.cover, x.agg.all.withInterval),
  };
}

export interface Violation {
  cellId: string;
  criterion: 'C1-pass' | 'C1-fail' | 'C2' | 'C3-coverage' | 'C3-upper' | 'C3-lower';
  value: number;
  threshold: number;
  se: number;
  /** Within 2 MCSE of the threshold (hypotheses §5): reported, and waivable only by the §10 neighbour rule. */
  marginal: boolean;
}

/** A coverage assessment needs a minimal number of guard-passing replicates; below it the cell is unassessed. */
const MIN_ASSESSED = 100;

function cellViolations(c: CellResult, method: MethodKey, m: number): Violation[] {
  const r = cellRates(c, method, m);
  if (r === null) return [];
  const v: Violation[] = [];
  const add = (
    criterion: Violation['criterion'],
    value: Rate,
    threshold: number,
    bad: boolean,
  ): void => {
    if (bad) {
      v.push({
        cellId: c.id,
        criterion,
        value: value.p,
        threshold,
        se: value.se,
        marginal: Math.abs(value.p - threshold) <= 2 * value.se,
      });
    }
  };
  if (c.spec.deltaRatio === -1) {
    add('C1-pass', r.pass, 0.075, r.pass.p > 0.075);
    add('C1-fail', r.fail, 0.075, r.fail.p > 0.075);
  } else if (c.spec.deltaRatio === 0) {
    add('C2', r.fail, 0.05, r.fail.p > 0.05);
  }
  if (method !== 'b0' && method !== 'signflip' && r.guardIn >= MIN_ASSESSED) {
    add('C3-coverage', r.coverage, 0.875, r.coverage.p < 0.875);
    add('C3-upper', r.missHi, 0.075, r.missHi.p > 0.075);
    add('C3-lower', r.missLo, 0.075, r.missLo.p > 0.075);
  }
  return v;
}

/** Neighbour cells: same family (everything but n), adjacent n in the grid. */
function familyKey(c: CellResult): string {
  const s = c.spec;
  return [s.group, s.shape, s.scale, s.r, s.deltaRatio, s.delta].join('|');
}

export interface PairEvaluation {
  valid: boolean;
  /** Valid when marginal violations with no violating neighbour are waived (hypotheses §10). */
  validLenient: boolean;
  violations: Violation[];
  cellsChecked: number;
}

export function evaluatePair(
  cells: readonly CellResult[],
  cls: InputClassId,
  method: MethodKey,
  N: number,
  m: number,
): PairEvaluation {
  const mine = cells.filter((c) => isValidityCell(c) && classOf(c) === cls && c.spec.n >= N);
  const violations: Violation[] = [];
  const byFamily = new Map<string, Map<number, Violation[]>>();
  for (const c of mine) {
    const vs = cellViolations(c, method, m);
    violations.push(...vs);
    const fam = byFamily.get(familyKey(c)) ?? new Map<number, Violation[]>();
    fam.set(c.spec.n, vs);
    byFamily.set(familyKey(c), fam);
  }
  let lenient = true;
  for (const v of violations) {
    if (!v.marginal) {
      lenient = false;
      break;
    }
    const cell = mine.find((c) => c.id === v.cellId);
    if (cell === undefined) continue;
    const fam = byFamily.get(familyKey(cell));
    const ns = [...(fam?.keys() ?? [])].sort((a, b) => a - b);
    const at = ns.indexOf(cell.spec.n);
    const neighbours = [ns[at - 1], ns[at + 1]].filter((x): x is number => x !== undefined);
    const neighbourFails = neighbours.some((n) =>
      (fam?.get(n) ?? []).some((w) => w.criterion === v.criterion),
    );
    if (neighbourFails) {
      lenient = false;
      break;
    }
  }
  return {
    valid: violations.length === 0,
    validLenient: lenient,
    violations,
    cellsChecked: mine.length,
  };
}

export interface Qualification {
  method: MethodKey;
  N: number;
  m: number;
  strict: boolean;
}

/** Spec §7.2: the lexicographically smallest valid (N, m); null if none. */
export function smallestValidPair(
  cells: readonly CellResult[],
  cls: InputClassId,
  method: MethodKey,
  lenient: boolean,
): Qualification | null {
  for (const N of N_GRID) {
    for (const m of M_GRID) {
      const e = evaluatePair(cells, cls, method, N, m);
      if (e.cellsChecked === 0) continue;
      if (lenient ? e.validLenient : e.valid) return { method, N, m, strict: !lenient };
    }
  }
  return null;
}

export interface PilotPower {
  mean: number;
  se: number;
  cells: number;
}

/** Spec §7.3: mean P(pass | A/A, δ = 0.05) over the pilot cells at the method's own (N, m); cells below N count 0. */
export function pilotPower(
  cells: readonly CellResult[],
  cls: InputClassId,
  method: MethodKey,
  N: number,
  m: number,
): PilotPower {
  const pilot = cells.filter(
    (c) =>
      c.status === 'ok' &&
      c.spec.group === 'G1G2' &&
      c.spec.deltaRatio === 0 &&
      [30, 100, 300].includes(c.spec.n) &&
      (cls === 'A' ? c.spec.classA : !c.spec.classA && (c.spec.r === 3 || c.spec.r === 5)),
  );
  let sum = 0;
  let varSum = 0;
  for (const c of pilot) {
    const r = cellRates(c, method, m);
    if (c.spec.n < N || r === null) continue;
    sum += r.pass.p;
    varSum += r.pass.se ** 2;
  }
  const k = pilot.length;
  return {
    mean: k === 0 ? Number.NaN : sum / k,
    se: k === 0 ? Number.NaN : Math.sqrt(varSum) / k,
    cells: k,
  };
}

export interface Selection {
  cls: InputClassId;
  qualifying: (Qualification & { power: PilotPower })[];
  winner: (Qualification & { power: PilotPower }) | null;
  /** Smallest valid pair per method under the hypotheses-§10 marginal-neighbour waiver (informational only). */
  lenient: Qualification[];
}

export function select(cells: readonly CellResult[], cls: InputClassId): Selection {
  const qualifying = SELECTABLE[cls].flatMap((method) => {
    const q = smallestValidPair(cells, cls, method, false);
    return q === null ? [] : [{ ...q, power: pilotPower(cells, cls, method, q.N, q.m) }];
  });
  let winner: Selection['winner'] = null;
  for (const q of qualifying) {
    if (winner === null) {
      winner = q;
      continue;
    }
    const tie = 2 * Math.sqrt(q.power.se ** 2 + winner.power.se ** 2);
    const diff = q.power.mean - winner.power.mean;
    if (
      diff > tie ||
      (Math.abs(diff) <= tie && SIMPLICITY.indexOf(q.method) < SIMPLICITY.indexOf(winner.method))
    ) {
      winner = q;
    }
  }
  const lenient = SELECTABLE[cls].flatMap((method) => {
    const q = smallestValidPair(cells, cls, method, true);
    return q === null ? [] : [q];
  });
  return { cls, qualifying, winner, lenient };
}
