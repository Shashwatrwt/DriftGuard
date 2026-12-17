import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { Xoshiro128 } from '../src/internal.js';
import { cellRates, parseRun } from './analysis.js';
import { baseMoments, calibrate, dataSeed, generateReplicate, solveBeta } from './dgm.js';
import { buildReport } from './report.js';
import { runGrid } from './runner.js';
import { fullGrid, MASTER, simulationsFor, smokeGrid, timingGrid } from './scenarios.js';

const SIM_DIR = new URL('.', import.meta.url).pathname;

/** Golden fingerprint of the smoke tier (SHA-256 of the cell lines only). Changes only if the engine, the DGM or
 *  the harness changes; update it deliberately, with the reason in the commit message. */
const SMOKE_SHA256 = '9d14b37ccfc12c7c3c1776533c5894284d10c1e6ce3aa3189f328af7c82a6d1a';

describe('scenario grid (pre-registration §3)', () => {
  const cells = fullGrid();
  const count = (g: string): number => cells.filter((c) => c.group === g).length;

  it('has the pre-registered number of cells per group', () => {
    expect(count('G1G2')).toBe(216);
    expect(count('G3')).toBe(232);
    expect(count('G4')).toBe(36);
    expect(count('G5')).toBe(4);
    expect(count('G6')).toBe(24);
    expect(count('G7')).toBe(4);
    expect(count('G8')).toBe(8);
    expect(cells).toHaveLength(524);
  });

  it('has unique cell ids and the pre-registered S by suite size', () => {
    expect(new Set(cells.map((c) => c.id)).size).toBe(cells.length);
    expect(simulationsFor(20)).toBe(10_000);
    expect(simulationsFor(300)).toBe(10_000);
    expect(simulationsFor(1000)).toBe(4_000);
    expect(simulationsFor(5000)).toBe(2_000);
    const g7 = cells.filter((c) => c.group === 'G7');
    expect(g7.every((c) => c.S === 500 && c.bcaReps === 200)).toBe(true);
  });

  it('marks exactly the three V4 cells and only Class A cells run Tango', () => {
    expect(cells.filter((c) => c.v4 === true)).toHaveLength(3);
    for (const c of cells) {
      expect(c.methods.includes('tango')).toBe(c.classA);
      if (c.classA) expect(c.scale === 'binary' && c.r === 1).toBe(true);
    }
  });

  it('smoke and timing tiers are small', () => {
    expect(smokeGrid()).toHaveLength(4);
    expect(smokeGrid().every((c) => c.S === 200)).toBe(true);
    expect(timingGrid()).toHaveLength(9);
  });
});

describe('data-generating mechanism', () => {
  it('calibrates β so that E[p_c] − E[p_b] equals the target (quadrature, 1e-9)', () => {
    for (const target of [0, -0.05, -0.1, 0.1]) {
      const m = baseMoments(1, 1, 0.5, target, 1, 3);
      expect(m.eCandidate - m.eBaseline).toBeCloseTo(target, 9);
    }
    expect(solveBeta(1, 1, 0.5, 0)).toBeCloseTo(0.0361, 3);
  });

  it('reproduces the arithmetic file §5 values to the printed 3 decimals', () => {
    const b = baseMoments(1, 1, 0.5, 0, 1, 1);
    expect(b.sigmaD).toBeCloseTo(0.599, 3);
    expect(b.eBaseline).toBeCloseTo(0.697, 3);
    expect(baseMoments(1, 1, 0.5, 0, 1 / 7, 3).sigmaD).toBeCloseTo(0.158, 3);
  });

  it('reports an infeasible sparse cell instead of running it', () => {
    expect(calibrate('sparse', 'binary', 3, -0.05).feasible).toBe(true);
    expect(calibrate('sparse', 'binary', 3, -0.5).feasible).toBe(false);
  });

  it('is deterministic, with replicate-unique case ids and distinct data seeds (spec §8.3)', () => {
    const cal = calibrate('base', 'binary', 3, 0);
    const make = (rep: number) =>
      generateReplicate(
        Xoshiro128.fromHex(dataSeed(MASTER, 'cell-x', rep, 'data')),
        `cell-x:${String(rep)}`,
        'base',
        'binary',
        30,
        3,
        cal,
      );
    const a = make(0);
    expect(make(0)).toEqual(a);
    const b = make(1);
    expect(a.cases.map((c) => c.caseId)[0]).toBe('cell-x:0:0');
    expect(new Set([...a.cases, ...b.cases].map((c) => c.caseId)).size).toBe(60);
    expect(a.cases.map((c) => c.baseline?.mean)).not.toEqual(b.cases.map((c) => c.baseline?.mean));
    const seeds = new Set<string>();
    for (let rep = 0; rep < 500; rep++)
      for (const cell of ['a', 'b']) seeds.add(dataSeed(MASTER, cell, rep, 'data'));
    expect(seeds.size).toBe(1000);
    expect(dataSeed(MASTER, 'a', 0, 'data')).not.toBe(dataSeed(MASTER, 'a', 0, 'other'));
  });

  it('aggregates attempts as Q4 does and keeps binary means on the 1/r lattice', () => {
    const cal = calibrate('base', 'binary', 5, 0);
    const rep = generateReplicate(
      Xoshiro128.fromHex(dataSeed(MASTER, 'lat', 0, 'data')),
      'lat:0',
      'base',
      'binary',
      200,
      5,
      cal,
    );
    for (const c of rep.cases) {
      expect(c.baseline?.nRepeats).toBe(5);
      expect(
        Math.abs((c.baseline?.mean ?? 0) * 5 - Math.round((c.baseline?.mean ?? 0) * 5)),
      ).toBeLessThan(1e-12);
      expect(c.attempts.sb).toBeCloseTo((c.baseline?.mean ?? 0) * 5, 12);
    }
  });
});

describe('harness validity (V2)', () => {
  it('only internal-runs.ts uses a non-production engine configuration', () => {
    const offenders: string[] = [];
    for (const file of readdirSync(SIM_DIR)) {
      if (!file.endsWith('.ts') || file === 'internal-runs.ts' || file === 'sim.test.ts') continue;
      const text = readFileSync(join(SIM_DIR, file), 'utf8');
      if (/analyzeInternal|seedHexOverride/.test(text)) offenders.push(file);
    }
    expect(offenders).toEqual([]);
  });

  it('the public API has no seed override (the production path is the one simulated)', async () => {
    const api = await import('../src/index.js');
    expect(Object.keys(api)).not.toContain('analyzeInternal');
    expect(Object.keys(api)).not.toContain('saltSeedHex');
  });
});

describe('smoke tier (breakage guard; it validates nothing statistically)', () => {
  it('reproduces its golden fingerprint inline, and the harness checks hold', async () => {
    const run = await runGrid('smoke', smokeGrid(), 1);
    expect(run.sha256).toBe(SMOKE_SHA256);
    expect(run.seedCollisions).toBe(0);

    const byId = (needle: string) => run.results.find((r) => r.id.includes(needle));
    // B-PR's margin false-pass exceeds B1's at r = 5 (the wrong baseline is exposed even at S = 200)
    const r5 = byId(':r5:dm1');
    const bpr = r5 === undefined ? null : cellRates(r5, 'bpr', 0);
    const b1 = r5 === undefined ? null : cellRates(r5, 'b1', 0);
    expect(bpr?.pass.p).toBeGreaterThan((b1?.pass.p ?? 1) + 0.1);
    // ... and B0 passes about half of margin cases
    const b0 = r5 === undefined ? null : cellRates(r5, 'b0', 0);
    expect(b0?.pass.p).toBeGreaterThan(0.35);

    for (const r of run.results) {
      expect(r.checks?.mirror.failures).toBe(0);
      expect(r.checks?.permutation.failures).toBe(0);
      expect(r.checks?.b0Identity.mismatches).toBe(0);
      expect(r.checks?.seedsDistinct).toBe(true);
      expect(r.checks?.fingerprintsDistinct).toBe(true);
    }
    // B-PR equals B1 bit for bit at r = 1
    const r1 = byId(':r1:');
    expect(r1?.checks?.bprIdentity.checked).toBe(200);
    expect(r1?.checks?.bprIdentity.mismatches).toBe(0);

    // the report builds from the raw lines and parses back
    const parsed = parseRun(run.lines.join('\n'));
    expect(parsed).toHaveLength(4);
    const text = buildReport(parsed, {
      seedCollisions: run.seedCollisions,
      seedsChecked: run.seedsChecked,
    });
    expect(text).toContain('SMOKE TIER');
    expect(text).toContain('V7 B-PR == B1 bit for bit at r = 1: 200 replicates, 0 mismatches PASS');
  }, 120_000);
});
