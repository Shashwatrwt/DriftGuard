import { describe, expect, it } from 'vitest';

import {
  cellRates,
  evaluatePair,
  mcse,
  pilotPower,
  rate,
  select,
  smallestValidPair,
} from './analysis.js';
import type { CellResult, GuardCounts, MethodAgg } from './cell.js';
import { M_VALUES } from './cell.js';
import type { MethodKey } from './comparators.js';
import type { CellSpec } from './scenarios.js';

interface Counts {
  pass: number;
  fail: number;
  cover?: number;
  missHi?: number;
  missLo?: number;
}

function agg(S: number, byM: (m: number) => Counts): MethodAgg {
  const byMap: Record<string, GuardCounts> = {};
  for (const m of M_VALUES) {
    const c = byM(m);
    byMap[String(m)] = {
      pass: c.pass,
      fail: c.fail,
      inc: S - c.pass - c.fail,
      guardIn: S,
      cover: c.cover ?? Math.round(0.9 * S),
      missHi: c.missHi ?? Math.round(0.05 * S),
      missLo: c.missLo ?? Math.round(0.05 * S),
    };
  }
  return {
    reps: S,
    raw: { pass: 0, fail: 0, inc: S },
    byM: byMap,
    all: { cover: Math.round(0.9 * S), missHi: 0, missLo: 0, withInterval: S },
    widthSum: 0,
    widthCount: 0,
    nonFinite: 0,
  };
}

function cell(
  over: Partial<CellSpec>,
  methods: Partial<Record<MethodKey, MethodAgg>>,
  S = 10_000,
): CellResult {
  const spec: CellSpec = {
    id: `t:${String(over.n ?? 100)}:${String(over.deltaRatio ?? 0)}:${over.scale ?? 'binary'}:${String(over.r ?? 3)}`,
    group: 'G1G2',
    kind: 'standard',
    shape: 'base',
    scale: 'binary',
    n: 100,
    r: 3,
    delta: 0.05,
    deltaRatio: 0,
    S,
    B: 4000,
    methods: [],
    classA: false,
    validity: true,
    ...over,
  };
  return {
    id: spec.id,
    spec,
    status: 'ok',
    calibration: null,
    S,
    methods,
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

describe('rates', () => {
  it('computes the binomial Monte Carlo standard error', () => {
    expect(mcse(0.05, 10_000)).toBeCloseTo(0.0021794, 6);
    expect(rate(500, 10_000)).toEqual({ p: 0.05, se: mcse(0.05, 10_000) });
  });
});

describe('criteria C1–C3 and the sequential selection (spec §7)', () => {
  // B1 is fine from n = 100; at n = 20 it is anti-conservative at the margin, and only when few differences are non-zero.
  // n = 20 margin: both error rates 0.09 (> 0.075); n = 100 margin: only the pass rate is too high (0.09).
  const cells = [
    cell({ n: 20, deltaRatio: -1 }, { b1: agg(10_000, () => ({ pass: 900, fail: 900 })) }),
    cell({ n: 20, deltaRatio: 0 }, { b1: agg(10_000, () => ({ pass: 100, fail: 10 })) }),
    cell({ n: 100, deltaRatio: -1 }, { b1: agg(10_000, () => ({ pass: 900, fail: 10 })) }),
    cell({ n: 100, deltaRatio: 0 }, { b1: agg(10_000, () => ({ pass: 4000, fail: 10 })) }),
  ];

  it('flags C1 violations at the margin and C2 at A/A, with point estimates', () => {
    const e = evaluatePair(cells, 'B', 'b1', 20, 0);
    expect(e.valid).toBe(false);
    // n = 20 breaches both C1 rates; n = 100 breaches C1-pass only. The A/A cells (fail 0.001) are fine.
    expect(e.violations.map((v) => v.criterion).sort()).toEqual(['C1-fail', 'C1-pass', 'C1-pass']);
    expect(e.cellsChecked).toBe(4);
  });

  it('applying N only removes cells below it, never adds a violation', () => {
    const e = evaluatePair(cells, 'B', 'b1', 100, 0);
    expect(e.cellsChecked).toBe(2);
    expect(e.violations.map((v) => v.criterion)).toEqual(['C1-pass']);
  });

  it('marks a violation within 2 MCSE of its threshold as marginal', () => {
    const marginal = cell(
      { n: 100, deltaRatio: -1 },
      { b1: agg(10_000, () => ({ pass: 760, fail: 10 })) },
    );
    const e = evaluatePair([marginal], 'B', 'b1', 20, 0);
    expect(e.violations[0]?.marginal).toBe(true);
    expect(e.valid).toBe(false);
    expect(e.validLenient).toBe(true);
    const far = cell(
      { n: 100, deltaRatio: -1 },
      { b1: agg(10_000, () => ({ pass: 900, fail: 10 })) },
    );
    expect(evaluatePair([far], 'B', 'b1', 20, 0).validLenient).toBe(false);
  });

  it('finds the smallest valid (N, m) lexicographically, or null', () => {
    // valid only when the guard m ≥ 5 removes the offending replicates at n = 20
    const withGuard = [
      cell(
        { n: 20, deltaRatio: -1 },
        { b1: agg(10_000, (m) => ({ pass: m >= 5 ? 300 : 900, fail: 100 })) },
      ),
      cell({ n: 20, deltaRatio: 0 }, { b1: agg(10_000, () => ({ pass: 100, fail: 10 })) }),
      cell({ n: 100, deltaRatio: -1 }, { b1: agg(10_000, () => ({ pass: 300, fail: 100 })) }),
    ];
    expect(smallestValidPair(withGuard, 'B', 'b1', false)).toMatchObject({ N: 20, m: 5 });
    expect(smallestValidPair(cells.slice(0, 2), 'B', 'b1', false)).toBeNull();
  });

  it('is vacuous for a method with no data and ignores comparators-only cells', () => {
    expect(evaluatePair(cells, 'B', 'bca', 20, 0).violations).toEqual([]);
    const first = cells[0];
    expect(first === undefined ? 'missing' : cellRates(first, 'bca', 0)).toBeNull();
  });

  it('exempts methods without an interval from C3 and checks coverage for the others', () => {
    const lowCover = agg(10_000, () => ({
      pass: 300,
      fail: 100,
      cover: 8000,
      missHi: 1000,
      missLo: 1000,
    }));
    const c = cell({ n: 100, deltaRatio: -1 }, { b1: lowCover, signflip: lowCover });
    expect(
      evaluatePair([c], 'B', 'b1', 20, 0)
        .violations.map((v) => v.criterion)
        .sort(),
    ).toEqual(['C3-coverage', 'C3-lower', 'C3-upper']);
    expect(evaluatePair([c], 'B', 'signflip', 20, 0).violations).toEqual([]);
  });

  it('scores pilot power at the method’s own N (cells below N contribute 0) and breaks ties by simplicity', () => {
    const pilot = (n: number, pass: number): CellResult[] =>
      [3, 5].map((r) =>
        cell(
          { n, r, deltaRatio: 0 },
          {
            b1: agg(10_000, () => ({ pass, fail: 0 })),
            bca: agg(10_000, () => ({ pass, fail: 0 })),
          },
        ),
      );
    const cs = [...pilot(30, 5000), ...pilot(100, 8000), ...pilot(300, 9000)];
    const all = pilotPower(cs, 'B', 'b1', 20, 0);
    expect(all.mean).toBeCloseTo((5000 + 8000 + 9000) / 3 / 10_000, 10);
    expect(all.cells).toBe(6);
    const atN100 = pilotPower(cs, 'B', 'b1', 100, 0);
    expect(atN100.mean).toBeCloseTo((0 + 8000 + 9000) / 3 / 10_000, 10);
  });

  it('chooses B1 on a tie and BCa when it is clearly more powerful', () => {
    const margin = (n: number): CellResult =>
      cell(
        { n, deltaRatio: -1 },
        {
          b1: agg(10_000, () => ({ pass: 300, fail: 100 })),
          bca: agg(10_000, () => ({ pass: 300, fail: 100 })),
        },
      );
    const aa = (n: number, r: number, b1: number, bca: number): CellResult =>
      cell(
        { n, r, deltaRatio: 0 },
        {
          b1: agg(10_000, () => ({ pass: b1, fail: 10 })),
          bca: agg(10_000, () => ({ pass: bca, fail: 10 })),
        },
      );
    const tie = [margin(100), aa(100, 3, 5000, 5050), aa(100, 5, 5000, 5050)];
    expect(select(tie, 'B').winner?.method).toBe('b1');
    const clear = [margin(100), aa(100, 3, 5000, 6000), aa(100, 5, 5000, 6000)];
    expect(select(clear, 'B').winner?.method).toBe('bca');
    const none = [
      cell(
        { n: 100, deltaRatio: -1 },
        {
          b1: agg(10_000, () => ({ pass: 3000, fail: 0 })),
          bca: agg(10_000, () => ({ pass: 3000, fail: 0 })),
        },
      ),
    ];
    expect(select(none, 'B').winner).toBeNull();
  });
});
