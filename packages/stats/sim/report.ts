/**
 * Turns the raw simulation output into the text report (criteria C1–C10, harness checks V1–V7, predictions, selection).
 * CLI: node --import tsx sim/report.ts --in docs/results/stats-sim-raw.jsonl [--out report.txt] [--seed-collisions N]
 * Every number is computed from the raw file; thresholds are the ones frozen in docs/results/stats-hypotheses.md.
 */
import { readFileSync, writeFileSync } from 'node:fs';

import { normalCdf, tQuantile } from '../src/internal.js';
import {
  cellRates,
  classOf,
  evaluatePair,
  isValidityCell,
  M_GRID,
  N_GRID,
  parseRun,
  select,
} from './analysis.js';
import type { InputClassId } from './analysis.js';
import type { CellResult } from './cell.js';
import type { MethodKey } from './comparators.js';
import { baseMoments } from './dgm.js';

const f3 = (x: number): string => (Number.isFinite(x) ? x.toFixed(3) : 'n/a');
const f4 = (x: number): string => (Number.isFinite(x) ? x.toFixed(4) : 'n/a');
const pct = (x: number): string => (Number.isFinite(x) ? `${(100 * x).toFixed(1)}%` : 'n/a');
const verdict = (ok: boolean): string => (ok ? 'PASS' : 'FAIL');

/** Reference values printed by docs/results/stats-spec-arithmetic.txt §5 (3 decimals), pasted with that provenance. */
const ARITHMETIC_V1: {
  scale: 'binary' | 'beta';
  r: number;
  delta: number;
  beta: number;
  sigmaD: number;
}[] = [
  { scale: 'binary', r: 1, delta: 0, beta: 0.036, sigmaD: 0.599 },
  { scale: 'binary', r: 1, delta: -0.05, beta: -0.244, sigmaD: 0.61 },
  { scale: 'binary', r: 3, delta: 0, beta: 0.036, sigmaD: 0.354 },
  { scale: 'binary', r: 3, delta: -0.05, beta: -0.244, sigmaD: 0.361 },
  { scale: 'binary', r: 5, delta: 0, beta: 0.036, sigmaD: 0.28 },
  { scale: 'binary', r: 5, delta: -0.05, beta: -0.244, sigmaD: 0.286 },
  { scale: 'beta', r: 1, delta: 0, beta: 0.036, sigmaD: 0.242 },
  { scale: 'beta', r: 1, delta: -0.05, beta: -0.244, sigmaD: 0.247 },
  { scale: 'beta', r: 3, delta: 0, beta: 0.036, sigmaD: 0.158 },
  { scale: 'beta', r: 3, delta: -0.05, beta: -0.244, sigmaD: 0.163 },
  { scale: 'beta', r: 5, delta: 0, beta: 0.036, sigmaD: 0.136 },
  { scale: 'beta', r: 5, delta: -0.05, beta: -0.244, sigmaD: 0.141 },
];

export interface ReportOptions {
  /** False when only one stage of the full run is present: selection and D4 are then not evaluated. Default true. */
  selection?: boolean;
  /** Free-text provenance lines printed at the top (commit, stages, digests). */
  provenanceLines?: string[];
  seedCollisions?: number;
  seedsChecked?: number;
}

function cellsWhere(cells: readonly CellResult[], p: (c: CellResult) => boolean): CellResult[] {
  return cells.filter((c) => c.status === 'ok' && p(c));
}

function rho(c: CellResult): number {
  const [sx, sy, sxx, syy, sxy, n] = c.corr;
  const cov = n * sxy - sx * sy;
  const v = (n * sxx - sx * sx) * (n * syy - sy * sy);
  return v > 0 ? cov / Math.sqrt(v) : Number.NaN;
}

function lagCorr(l: {
  sumXY: number;
  sumX: number;
  sumY: number;
  sumXX: number;
  sumYY: number;
  pairs: number;
}): number {
  const n = l.pairs;
  const v = (n * l.sumXX - l.sumX ** 2) * (n * l.sumYY - l.sumY ** 2);
  return v > 0 ? (n * l.sumXY - l.sumX * l.sumY) / Math.sqrt(v) : 0;
}

export function buildReport(cells: readonly CellResult[], opts: ReportOptions = {}): string {
  const out: string[] = [];
  const p = (s = ''): void => void out.push(s);
  const ok = cells.filter((c) => c.status === 'ok');
  for (const line of opts.provenanceLines ?? []) p(line);
  p(
    `cells: ${String(cells.length)} (ok ${String(ok.length)}, infeasible ${String(cells.length - ok.length)})`,
  );
  p(`replicates: ${String(ok.reduce((a, c) => a + c.S, 0))}`);
  for (const c of cells.filter((x) => x.status !== 'ok')) p(`infeasible (not run): ${c.id}`);

  const smoke = cells.filter((c) => c.spec.group === 'SMOKE' && c.status === 'ok');
  if (smoke.length > 0) {
    p(
      '\n== SMOKE TIER: rates per method (S = 200: a breakage guard, it validates nothing; MCSE ≈ 0.015–0.035) ==',
    );
    for (const c of smoke) {
      p(
        `${c.id}  (Δ/δ = ${String(c.spec.deltaRatio)}, r = ${String(c.spec.r)}, ${c.spec.scale}, n = ${String(c.spec.n)})`,
      );
      for (const method of [
        'b0',
        'b1',
        'bca',
        'pct',
        'signflip',
        'bpr',
        'bpr2',
        'b2',
        'tango',
      ] as MethodKey[]) {
        const r = cellRates(c, method, 0);
        if (r === null) continue;
        const cover = method === 'b0' || method === 'signflip' ? '   n/a' : f3(r.coverageAll.p);
        p(
          `  ${method.padEnd(8)} pass ${f3(r.pass.p)}  fail ${f3(r.fail.p)}  inconclusive ${f3(r.inc.p)}  coverage ${cover}`,
        );
      }
    }
  }

  // ------------------------------------------------------------------ harness checks
  p('\n== HARNESS CHECKS (a failure voids the affected results) ==');
  // V1
  let v1Worst = 0;
  const v1Rows: string[] = [];
  for (const ref of ARITHMETIC_V1) {
    const m = baseMoments(1, 1, 0.5, ref.delta, ref.scale === 'binary' ? 1 : 1 / 7, ref.r);
    const dBeta = Math.abs(m.beta - ref.beta);
    const dSigma = Math.abs(m.sigmaD - ref.sigmaD);
    v1Worst = Math.max(v1Worst, dBeta, dSigma);
    v1Rows.push(
      `  ${ref.scale} r=${String(ref.r)} Δ=${String(ref.delta)}: β ${f4(m.beta)} vs ${String(ref.beta)}; σ_d ${f4(m.sigmaD)} vs ${String(ref.sigmaD)}`,
    );
  }
  p(
    `V1a calibration vs arithmetic file §5 (reference printed to 3 decimals, so the match is to 5e-4, not the 1e-6 of the pre-registration): worst |diff| ${f4(v1Worst)} ${verdict(v1Worst <= 5e-4 + 1e-12)}`,
  );
  for (const row of v1Rows) p(row);
  let v1b = 0;
  let v1bBad = 0;
  for (const c of cellsWhere(
    cells,
    (x) => x.spec.kind === 'standard' && x.spec.shape !== 'mcar' && x.calibration !== null,
  )) {
    const S = c.S;
    const mean = c.moments.estSum / S;
    const sd = Math.sqrt(Math.max(0, c.moments.estSumSq / S - mean * mean));
    const z = Math.abs(mean - (c.calibration?.target ?? 0)) / (sd / Math.sqrt(S));
    v1b++;
    if (z > 3) v1bBad++;
  }
  p(
    `V1b mean Δ̂ within 3 MCSE of the target Δ: ${String(v1b - v1bBad)}/${String(v1b)} cells ${verdict(v1bBad === 0)} (at 3 SE, about ${(v1b * 0.0027).toFixed(1)} chance exceedances are expected by chance in ${String(v1b)} cells)`,
  );
  // V3
  const seedBad = ok.filter(
    (c) => c.checks !== null && (!c.checks.seedsDistinct || !c.checks.fingerprintsDistinct),
  );
  p(
    `V3 seeds distinct within every cell, resample fingerprints distinct: ${verdict(seedBad.length === 0)}`,
  );
  if (opts.seedCollisions !== undefined) {
    p(
      `V3 whole-run 64-bit seed prefixes: ${String(opts.seedsChecked ?? 0)} checked, ${String(opts.seedCollisions)} collisions ${verdict(opts.seedCollisions === 0)}`,
    );
  }
  // V5
  let v5Bad = 0;
  let v5N = 0;
  for (const c of ok) {
    if (c.indicator === null) continue;
    const bound = 4 / Math.sqrt(c.S);
    for (const l of [c.indicator.lagPass, c.indicator.lagFail]) {
      v5N++;
      if (Math.abs(lagCorr(l)) > bound) v5Bad++;
    }
  }
  p(
    `V5 lag-1 autocorrelation within 4/√S: ${String(v5N - v5Bad)}/${String(v5N)} indicators ${verdict(v5Bad === 0)} (4 SE exceedances expected by chance: ${(v5N * 6e-5).toFixed(2)})`,
  );
  // V6
  const ratios: number[] = [];
  for (const c of ok) {
    if (c.indicator === null || c.S < 1000) continue;
    for (const counts of [c.indicator.batchPass, c.indicator.batchFail]) {
      const size = c.S / counts.length;
      const q = counts.reduce((a, b) => a + b, 0) / c.S;
      if (q < 0.02 || q > 0.98) continue;
      const rates = counts.map((x) => x / size);
      const mean = rates.reduce((a, b) => a + b, 0) / rates.length;
      const variance = rates.reduce((a, b) => a + (b - mean) ** 2, 0) / (rates.length - 1);
      ratios.push(variance / ((q * (1 - q)) / size));
    }
  }
  const v6 = ratios.length === 0 ? Number.NaN : ratios.reduce((a, b) => a + b, 0) / ratios.length;
  p(
    `V6 batch-variance / binomial-variance, mean over ${String(ratios.length)} cell-indicators: ${f3(v6)} (accept 0.9–1.1) ${ratios.length === 0 ? 'NOT ASSESSED' : verdict(v6 >= 0.9 && v6 <= 1.1)}`,
  );
  // V4
  const v4 = ok.filter((c) => c.checks?.v4 != null);
  for (const c of v4) {
    const x = c.checks?.v4;
    if (x == null) continue;
    const tol = 2 * Math.SQRT2;
    const se = (k: number): number => Math.sqrt(((k / x.reps) * (1 - k / x.reps)) / x.reps);
    const dp = Math.abs(x.passProduction - x.passSalted) / x.reps;
    const df = Math.abs(x.failProduction - x.failSalted) / x.reps;
    const bound = (k: number): number => tol * se(k);
    p(
      `V4 ${c.id}: pass ${f4(x.passProduction / x.reps)} vs ${f4(x.passSalted / x.reps)} (|diff| ${f4(dp)} ≤ ${f4(bound(x.passProduction))}? ${verdict(dp <= bound(x.passProduction))}); fail ${f4(x.failProduction / x.reps)} vs ${f4(x.failSalted / x.reps)} (${verdict(df <= bound(x.failProduction) || (x.failProduction === 0 && x.failSalted === 0))}); verdict disagreement ${pct(x.verdictDisagree / x.reps)}`,
    );
  }
  // V7
  const sum = (f: (c: CellResult) => number): number => ok.reduce((a, c) => a + f(c), 0);
  const bprChecked = sum((c) => c.checks?.bprIdentity.checked ?? 0);
  const bprBad = sum((c) => c.checks?.bprIdentity.mismatches ?? 0);
  p(
    `V7 B-PR == B1 bit for bit at r = 1: ${String(bprChecked)} replicates, ${String(bprBad)} mismatches ${bprChecked === 0 ? 'NOT ASSESSED' : verdict(bprBad === 0)}`,
  );
  p(
    `V7 B0 verdict == (Δ̂ > −δ): ${String(sum((c) => c.checks?.b0Identity.checked ?? 0))} replicates, ${String(sum((c) => c.checks?.b0Identity.mismatches ?? 0))} mismatches`,
  );
  const mirrorN = sum((c) => c.checks?.mirror.checks ?? 0);
  p(
    `V7 swap mirror (B1 exact, BCa/Tango 1e-12, seed identical): ${String(mirrorN)} checks, ${String(sum((c) => c.checks?.mirror.failures ?? 0))} failures, max error ${String(Math.max(0, ...ok.map((c) => c.checks?.mirror.maxError ?? 0)))}`,
  );
  p(
    `V7 permutation bit-identical: ${String(sum((c) => c.checks?.permutation.checks ?? 0))} checks, ${String(sum((c) => c.checks?.permutation.failures ?? 0))} failures`,
  );
  const nonFinite = sum((c) => Object.values(c.methods).reduce((a, m) => a + m.nonFinite, 0));
  p(`non-finite intervals produced by any method: ${String(nonFinite)}`);

  // ------------------------------------------------------------------ C4: wrong baselines exposed
  p('\n== C4: wrong baselines must be exposed (if not, the harness is suspect: stop) ==');
  const c4cells = cellsWhere(
    cells,
    (c) =>
      c.spec.group === 'G1G2' &&
      c.spec.deltaRatio === -1 &&
      !c.spec.classA &&
      c.spec.n >= 100 &&
      (c.spec.r === 3 || c.spec.r === 5),
  );
  let c4ok = c4cells.length > 0;
  for (const c of c4cells) {
    const b0 = cellRates(c, 'b0', 0);
    const bpr = cellRates(c, 'bpr', 0);
    const b1 = cellRates(c, 'b1', 0);
    if (b0 === null || bpr === null || b1 === null) continue;
    const exposed = b0.pass.p > 0.4 && bpr.pass.p > 0.075 && bpr.coverageAll.p < 0.75;
    if (!exposed) c4ok = false;
    const predicted = c.spec.r === 3 ? [0.171, 0.658] : [0.231, 0.538];
    p(
      `  ${c.spec.scale} n=${String(c.spec.n)} r=${String(c.spec.r)}: B0 pass ${f3(b0.pass.p)}; B-PR pass ${f3(bpr.pass.p)} (P1 ${String(predicted[0])}), coverage ${f3(bpr.coverageAll.p)} (P1 ${String(predicted[1])}); B1 pass ${f3(b1.pass.p)} ${exposed ? '' : 'NOT EXPOSED'}`,
    );
  }
  p(`C4 ${c4cells.length === 0 ? 'NOT ASSESSED (no such cells in this tier)' : verdict(c4ok)}`);

  // ------------------------------------------------------------------ selection
  p('\n== SELECTION (spec §7; criteria C1–C3 evaluated on point estimates) ==');
  const selecting = opts.selection !== false;
  if (!selecting) {
    p(
      'NOT EVALUATED: selection (D1–D3: method, N_MIN, m) and D4 are evaluated only after BOTH stages have completed (run plan, decision 2).',
    );
  }
  for (const cls of selecting ? (['A', 'B'] as InputClassId[]) : []) {
    const validity = cells.filter((c) => isValidityCell(c) && classOf(c) === cls);
    p(`Class ${cls}: ${String(validity.length)} validity cells`);
    if (validity.length === 0) continue;
    const sel = select(cells, cls);
    for (const method of [
      'b1',
      'bca',
      'tango',
      'signflip',
      'b0',
      'pct',
      'bpr',
      'bpr2',
      'b2',
    ] as MethodKey[]) {
      if (cls === 'B' && method === 'tango') continue;
      const row = N_GRID.map((N) => {
        const firstValid = M_GRID.find((m) => evaluatePair(cells, cls, method, N, m).valid);
        return firstValid === undefined
          ? `N=${String(N)}:-`
          : `N=${String(N)}:m${String(firstValid)}`;
      });
      p(`  ${method.padEnd(8)} smallest valid m per N: ${row.join('  ')}`);
    }
    for (const q of sel.qualifying)
      p(
        `  qualifies: ${q.method} at (N=${String(q.N)}, m=${String(q.m)}), pilot power ${f3(q.power.mean)} ± ${f4(q.power.se)}`,
      );
    p(
      `  winner: ${sel.winner === null ? 'NONE (spec §7.4: unvalidated class; criteria not relaxed; stop and ask)' : `${sel.winner.method} (N=${String(sel.winner.N)}, m=${String(sel.winner.m)})`}`,
    );
    p(
      `  informational, hypotheses-§10 marginal-neighbour reading: ${sel.lenient.map((q) => `${q.method}(N=${String(q.N)},m=${String(q.m)})`).join(', ') || 'none'}`,
    );
    // what blocks N = 20, m = 0 for the selectable methods
    for (const method of ['b1', 'bca', 'tango'] as MethodKey[]) {
      if (cls === 'B' && method === 'tango') continue;
      const e = evaluatePair(cells, cls, method, 20, 0);
      const worst = [...e.violations]
        .sort((a, b) => Math.abs(b.value - b.threshold) - Math.abs(a.value - a.threshold))
        .slice(0, 4);
      p(
        `  ${method} at (N=20, m=0): ${String(e.violations.length)} violations in ${String(e.cellsChecked)} cells${worst.length > 0 ? '; worst: ' : ''}${worst.map((v) => `${v.cellId} ${v.criterion}=${f3(v.value)}${v.marginal ? ' (marginal)' : ''}`).join('; ')}`,
      );
    }
  }

  // ------------------------------------------------------------------ predictions about method behaviour
  p('\n== P2/P4/P5/P6/P8: observed vs predicted ==');
  for (const c of cellsWhere(
    cells,
    (x) =>
      x.spec.group === 'G1G2' &&
      x.spec.deltaRatio === 0 &&
      x.spec.r === 1 &&
      x.spec.scale === 'binary' &&
      [30, 100, 300, 1000].includes(x.spec.n),
  )) {
    const r = cellRates(c, 'b1', 0);
    if (r !== null)
      p(
        `  P4 binary r=1 n=${String(c.spec.n)} A/A B1 P(pass) ${f3(r.pass.p)} ± ${f4(r.pass.se)} (predicted 0.107/0.205/0.420/0.840 for n=30/100/300/1000)`,
      );
  }
  for (const c of cellsWhere(
    cells,
    (x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === 0 && x.spec.n === 100 && x.spec.r === 3,
  )) {
    const r = cellRates(c, 'b1', 0);
    if (r !== null)
      p(
        `  P5 ${c.spec.scale} r=3 n=100 A/A B1 P(pass) ${f3(r.pass.p)} ± ${f4(r.pass.se)} (predicted ${c.spec.scale === 'binary' ? '0.40' : '0.93'})`,
      );
  }
  for (const c of cellsWhere(
    cells,
    (x) => x.spec.group === 'G1G2' && x.spec.deltaRatio === -1 && x.spec.n >= 100 && x.spec.r > 1,
  )) {
    const r = cellRates(c, 'b0', 0);
    if (r !== null && c.spec.n >= 100)
      p(
        `  P2 B0 false pass ${c.spec.scale} n=${String(c.spec.n)} r=${String(c.spec.r)}: ${f3(r.pass.p)} (predicted 0.45–0.55)`,
      );
  }
  for (const c of cellsWhere(
    cells,
    (x) =>
      x.spec.group === 'G3' &&
      x.spec.deltaRatio === -1 &&
      ['zv50', 'zv80', 'ceil'].includes(x.spec.shape),
  )) {
    const r = cellRates(c, 'signflip', 0);
    if (r !== null)
      p(
        `  P6 sign-flip margin P(pass) ${c.spec.shape} ${c.spec.scale} r=${String(c.spec.r)} n=${String(c.spec.n)}: ${f3(r.pass.p)} (predicted > 0.075)`,
      );
  }
  for (const c of cellsWhere(
    cells,
    (x) => x.spec.group === 'G1G2' && x.spec.n === 5000 && x.spec.deltaRatio === -1,
  )) {
    const a = cellRates(c, 'b1', 0);
    const b = cellRates(c, 'bca', 0);
    if (a !== null && b !== null)
      p(
        `  P8 n=5000 ${c.spec.scale} r=${String(c.spec.r)} margin pass B1 ${f3(a.pass.p)} vs BCa ${f3(b.pass.p)} (diff ${f4(b.pass.p - a.pass.p)}, 3·MCSE ${f4(3 * Math.hypot(a.pass.se, b.pass.se))})`,
      );
  }

  // ------------------------------------------------------------------ C5 / C5b / C6
  p('\n== C5: guidance formula (B1 A/A P(pass) vs Φ(δ√n/σ_d − t), tolerance 0.10) ==');
  let c5Bad = 0;
  let c5N = 0;
  for (const c of cellsWhere(
    cells,
    (x) =>
      x.spec.group === 'G1G2' &&
      x.spec.deltaRatio === 0 &&
      !x.spec.classA &&
      [30, 100, 300, 1000].includes(x.spec.n),
  )) {
    const sigma = c.calibration?.sigmaD;
    const r = cellRates(c, 'b1', 0);
    if (sigma == null || r === null) continue;
    const predicted = normalCdf(
      (c.spec.delta * Math.sqrt(c.spec.n)) / sigma - tQuantile(0.95, c.spec.n - 1),
    );
    c5N++;
    if (Math.abs(r.pass.p - predicted) > 0.1) c5Bad++;
    p(
      `  ${c.spec.scale} r=${String(c.spec.r)} n=${String(c.spec.n)}: simulated ${f3(r.pass.p)} predicted ${f3(predicted)}`,
    );
  }
  p(
    `C5 ${c5N === 0 ? 'NOT ASSESSED' : verdict(c5Bad === 0)} (${String(c5N - c5Bad)}/${String(c5N)} within ±0.10)`,
  );
  p(
    '\n== C5b: conservative guidance (share of replicates with nNeededConservative ≥ population nNeeded; required ≥ 0.75) ==',
  );
  let c5bBad = 0;
  let c5bN = 0;
  for (const c of cellsWhere(
    cells,
    (x) =>
      x.spec.group === 'G1G2' &&
      x.spec.deltaRatio === 0 &&
      !x.spec.classA &&
      [100, 300].includes(x.spec.n),
  )) {
    const g = c.guidance;
    if (g === null) continue;
    if (g.popNNeeded === null || g.counted === 0) continue;
    c5bN++;
    const cons = g.conservativeAtLeast / g.counted;
    if (cons < 0.75) c5bBad++;
    p(
      `  ${c.spec.scale} r=${String(c.spec.r)} n=${String(c.spec.n)}: population nNeeded ${String(g.popNNeeded)}; conservative ≥ ${f3(cons)}; point ≥ ${f3(g.pointAtLeast / g.counted)}`,
    );
  }
  p(`C5b ${c5bN === 0 ? 'NOT ASSESSED' : verdict(c5bBad === 0)}`);
  p('\n== C6: pairing earns its keep (beta, realised correlation ≥ 0.5, n ∈ {100, 300}, Δ = 0) ==');
  let c6Bad = 0;
  let c6N = 0;
  for (const c of cellsWhere(
    cells,
    (x) =>
      x.spec.group === 'G1G2' &&
      x.spec.scale === 'beta' &&
      x.spec.deltaRatio === 0 &&
      [100, 300].includes(x.spec.n),
  )) {
    const a = cellRates(c, 'b1', 0);
    const b = cellRates(c, 'b2', 0);
    const corr = rho(c);
    if (a === null || b === null || !(corr >= 0.5)) continue;
    c6N++;
    const margin = 2 * Math.SQRT2 * Math.max(a.pass.se, b.pass.se);
    const good = a.pass.p - b.pass.p > margin;
    if (!good) c6Bad++;
    p(
      `  r=${String(c.spec.r)} n=${String(c.spec.n)} ρ=${f3(corr)}: B1 ${f3(a.pass.p)} vs B2 ${f3(b.pass.p)} (needs > ${f4(margin)}) ${good ? '' : 'NOT SHOWN'}`,
    );
  }
  p(`C6 ${c6N === 0 ? 'NOT ASSESSED' : verdict(c6Bad === 0)}`);

  // ------------------------------------------------------------------ G4 / D4
  p('\n== D4 / G4: A/A P(pass) at n = 100, r = 3 by δ (B1 and BCa, m = 0) ==');
  if (!selecting) p('NOT EVALUATED until both stages have completed.');
  for (const delta of selecting ? [0.02, 0.03, 0.05, 0.1] : []) {
    for (const scale of ['binary', 'beta']) {
      const c = cellsWhere(
        cells,
        (x) =>
          (x.spec.group === 'G4' || x.spec.group === 'G1G2') &&
          x.spec.delta === delta &&
          x.spec.scale === scale &&
          x.spec.n === 100 &&
          x.spec.r === 3 &&
          x.spec.deltaRatio === 0 &&
          x.spec.shape === 'base',
      )[0];
      if (c === undefined) continue;
      const a = cellRates(c, 'b1', 0);
      const b = cellRates(c, 'bca', 0);
      p(
        `  δ=${String(delta)} ${scale}: B1 ${f3(a?.pass.p ?? Number.NaN)}, BCa ${f3(b?.pass.p ?? Number.NaN)}`,
      );
    }
  }

  // ------------------------------------------------------------------ G5 / G6 / G7 / G8
  p(
    '\n== G5 shared baseline (P10: variance of the count of passes among 20 PRs vs binomial; predicted ≈ 4.9, falsified if < 2.5 or > 8) ==',
  );
  for (const c of cellsWhere(cells, (x) => x.spec.group === 'G5')) {
    for (const [method, s] of Object.entries(c.shared ?? {})) {
      const b = s.baselines;
      for (const which of ['pass', 'fail'] as const) {
        const sum1 = which === 'pass' ? s.passSum : s.failSum;
        const sq = which === 'pass' ? s.passSq : s.failSq;
        const q = sum1 / (b * s.K);
        const varCount = sq / b - (sum1 / b) ** 2;
        const binom = s.K * q * (1 - q);
        p(
          `  ${c.id} ${method} ${which}: rate ${f4(q)}, var ${f3(varCount)}, binomial ${f3(binom)}, ratio ${binom > 0 ? f3(varCount / binom) : 'n/a'}`,
        );
      }
    }
  }
  p(
    '\n== G6 multiplicity (C9: both ≤ 0.075; unadjusted any-fail is predicted to exceed it for K = 5; P11/D6: fallback share) ==',
  );
  let c9Bad = 0;
  let c9N = 0;
  let fallbackWorst = 0;
  for (const c of cellsWhere(cells, (x) => x.spec.group === 'G6')) {
    for (const [method, a] of Object.entries(c.multi ?? {})) {
      const S = a.reps;
      const isAll = c.spec.situation === 'all-margin';
      const holm = (isAll ? a.anyFailCombine : a.overallPassCombine) / S;
      const bonf = isAll ? a.anyFailBonferroni / S : holm;
      const unadj = (isAll ? a.anyFailUnadjusted : a.overallPassUnadjusted) / S;
      c9N++;
      if (holm > 0.075 || bonf > 0.075) c9Bad++;
      if (c.spec.n >= 100) fallbackWorst = Math.max(fallbackWorst, a.fallbackFamilies / S);
      p(
        `  ${c.id} ${method}: ${isAll ? 'any-fail' : 'overall-pass'} combine ${f4(holm)}, Bonferroni ${f4(bonf)}, unadjusted ${f4(unadj)}; fallback families ${pct(a.fallbackFamilies / S)}`,
      );
    }
  }
  p(
    `C9 ${c9N === 0 ? 'NOT ASSESSED' : verdict(c9Bad === 0)}; worst fallback share at n ≥ 100: ${pct(fallbackWorst)} (D6 trigger at ≥ 5%)`,
  );
  p('\n== G7 beyond the validated range (informational) ==');
  for (const c of cellsWhere(cells, (x) => x.spec.group === 'G7')) {
    const a = cellRates(c, 'b1', 0);
    const b = cellRates(c, 'bca', 0);
    p(
      `  ${c.id}: B1 pass ${f3(a?.pass.p ?? Number.NaN)} fail ${f3(a?.fail.p ?? Number.NaN)} cov ${f3(a?.coverage.p ?? Number.NaN)}; BCa pass ${f3(b?.pass.p ?? Number.NaN)} fail ${f3(b?.fail.p ?? Number.NaN)} cov ${f3(b?.coverage.p ?? Number.NaN)}`,
    );
  }
  p(
    '\n== G8 bootstrap size (C10: |rate(B=4000) − rate(B=20000)| ≤ 0.01; P9: verdict flip rate) ==',
  );
  let c10Bad = 0;
  let c10N = 0;
  for (const c of cellsWhere(cells, (x) => x.spec.group === 'G8')) {
    const b = c.bsize;
    if (b === null) continue;
    const dp = Math.abs(b.passB - b.pass4k) / b.reps;
    const df = Math.abs(b.failB - b.fail4k) / b.reps;
    c10N++;
    if (dp > 0.01 || df > 0.01) c10Bad++;
    p(
      `  ${c.id}: pass ${f4(b.pass4k / b.reps)} vs ${f4(b.passB / b.reps)} (Δ ${f4(dp)}), fail ${f4(b.fail4k / b.reps)} vs ${f4(b.failB / b.reps)} (Δ ${f4(df)}); verdict flip rate ${pct(b.disagree / b.reps)}`,
    );
  }
  p(`C10 ${c10N === 0 ? 'NOT ASSESSED' : verdict(c10Bad === 0)}`);

  // ------------------------------------------------------------------ power curves
  p('\n== POWER CURVES: P(pass) by Δ/δ (G1G2, m = 0) ==');
  for (const method of ['b1', 'bca'] as MethodKey[]) {
    p(`method ${method}: columns Δ/δ = 0, −0.5, −1, −1.5, −2, −3`);
    for (const scale of ['binary', 'beta']) {
      for (const r of [1, 3, 5]) {
        for (const n of [20, 30, 100, 300, 1000, 5000]) {
          const row = [0, -0.5, -1, -1.5, -2, -3].map((ratio) => {
            const c = cellsWhere(
              cells,
              (x) =>
                x.spec.group === 'G1G2' &&
                x.spec.scale === scale &&
                x.spec.r === r &&
                x.spec.n === n &&
                x.spec.deltaRatio === ratio,
            )[0];
            const rr = c === undefined ? null : cellRates(c, method, 0);
            return rr === null ? '  n/a ' : f3(rr.pass.p);
          });
          if (row.some((x) => x.trim() !== 'n/a'))
            p(`  ${scale.padEnd(6)} r=${String(r)} n=${String(n).padStart(4)}: ${row.join(' ')}`);
        }
      }
    }
  }
  return `${out.join('\n')}\n`;
}

if (process.argv[1]?.endsWith('report.ts') === true) {
  const arg = (n: string): string | undefined => {
    const i = process.argv.indexOf(`--${n}`);
    return i < 0 ? undefined : process.argv[i + 1];
  };
  // --in may be repeated (one file per stage)
  const inputs = process.argv.flatMap((a, i) => (a === '--in' ? [process.argv[i + 1] ?? ''] : []));
  if (inputs.length === 0)
    throw new Error('usage: report.ts --in raw.jsonl [--in more.jsonl] [--out report.txt]');
  const cells: CellResult[] = [];
  const headers: Record<string, unknown>[] = [];
  for (const file of inputs) {
    const text = readFileSync(file, 'utf8');
    cells.push(...parseRun(text));
    const first = text.split('\n')[0] ?? '';
    headers.push(JSON.parse(first) as Record<string, unknown>);
  }
  const provenanceLines = inputs.map((file, i) => {
    const h = headers[i] ?? {};
    const sessions = (h.sessions as Record<string, unknown>[] | undefined) ?? [];
    const last = sessions[sessions.length - 1] ?? {};
    return `input ${file}: tier ${String(h.tier)} stage ${String(h.stage)} cells ${String(h.cells)} cellsSha256 ${String(h.cellsSha256)} commit ${String(last.commit)} dirty ${String(last.dirty)} dirtyRelevant ${String(last.dirtyRelevant)} codeSha256 ${String(h.codeSha256).slice(0, 16)} node ${String(last.node)} v8 ${String(last.v8)} sessions ${String(sessions.length)}`;
  });
  const codes = new Set(headers.map((h) => String(h.codeSha256)));
  if (codes.size > 1)
    provenanceLines.push(
      'WARNING: the inputs were produced by DIFFERENT code (codeSha256 differs).',
    );
  const fullStages = new Set(headers.filter((h) => h.tier === 'full').map((h) => h.stage));
  const hasFull = headers.some((h) => h.tier === 'full');
  const selection = !hasFull || (fullStages.has(1) && fullStages.has(2));
  const collisions = arg('seed-collisions');
  const checked = arg('seeds-checked');
  const text = buildReport(cells, {
    selection,
    provenanceLines,
    ...(collisions === undefined ? {} : { seedCollisions: Number(collisions) }),
    ...(checked === undefined ? {} : { seedsChecked: Number(checked) }),
  });
  const out = arg('out');
  if (out === undefined) process.stdout.write(text);
  else writeFileSync(out, text);
}
