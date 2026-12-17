import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { parseRun } from './analysis.js';
import { codeSha256, collectProvenance } from './provenance.js';
import { cellListSha256 } from './runner.js';
import { fullGrid, simulationsFor, smokeGrid, stageGrid } from './scenarios.js';
import { runStage, StoppedEarly } from './store.js';

/** Digest of the smoke tier's cell lines (the same value as in sim.test.ts). */
const SMOKE_CELLS_SHA256 = '9d14b37ccfc12c7c3c1776533c5894284d10c1e6ce3aa3189f328af7c82a6d1a';

describe('declared stages (run plan, decision 2)', () => {
  const full = fullGrid();
  const s1 = stageGrid(1);
  const s2 = stageGrid(2);

  it('partition the 524 cells: Stage 1 is n ≤ 300, Stage 2 is n > 300', () => {
    expect(s1).toHaveLength(448);
    expect(s2).toHaveLength(76);
    expect(s1.every((c) => c.n <= 300)).toBe(true);
    expect(s2.every((c) => c.n > 300)).toBe(true);
    expect([...s1, ...s2].map((c) => c.id).sort()).toEqual(full.map((c) => c.id).sort());
  });

  it('Stage 1 keeps the pre-registered S in every cell', () => {
    const byId = new Map(full.map((c) => [c.id, c.S]));
    for (const c of s1) expect(c.S).toBe(byId.get(c.id));
  });

  it('Stage 2 applies the fallback (n = 1000 → 2000, n = 5000 → 1000), keeps G7, and the cap changes nothing further', () => {
    for (const c of s2) {
      if (c.n === 1000) expect(c.S).toBe(simulationsFor(1000) / 2);
      else if (c.n === 5000) expect(c.S).toBe(simulationsFor(5000) / 2);
      else expect([c.group, c.S]).toEqual(['G7', 500]);
    }
    expect(s2.filter((c) => c.group === 'G7')).toHaveLength(4);
    // the cap (S ≤ 2000, ≤ 1000 at n = 5000) equals the fallback at n ≥ 1000, so it alters no Stage 2 cell
    expect(s2.every((c) => c.n !== 1000 || c.S === 2000)).toBe(true);
  });

  it('give distinct cell-list hashes', () => {
    expect(cellListSha256(s1)).not.toBe(cellListSha256(s2));
    expect(cellListSha256(s1)).toBe(cellListSha256(stageGrid(1)));
  });
});

describe('provenance', () => {
  it('records commit, dirty flags, versions, worker count and a stable code hash', () => {
    const p = collectProvenance(4);
    expect(p.commit).toMatch(/^[0-9a-f]{40}$|^unknown$/);
    expect(typeof p.dirty).toBe('boolean');
    expect(typeof p.dirtyRelevant).toBe('boolean');
    expect(p.node).toBe(process.version);
    expect(p.v8).toBe(process.versions.v8);
    expect(p.workers).toBe(4);
    expect(p.codeSha256).toMatch(/^[0-9a-f]{64}$/);
    expect(codeSha256()).toBe(p.codeSha256);
  });
});

describe('resumable stage runs', () => {
  const dirs: string[] = [];
  afterEach(() => {
    for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
  });
  const tmp = (): string => {
    const d = mkdtempSync(join(tmpdir(), 'stats-resume-'));
    dirs.push(d);
    return d;
  };
  const common = (out: string, extra: Record<string, unknown> = {}) => ({
    out,
    tier: 'smoke',
    stage: null,
    workers: 1,
    provenance: collectProvenance(1),
    ...extra,
  });

  it('an interrupted run continues without redoing finished cells and ends with the same digest', async () => {
    const out = join(tmp(), 'smoke.jsonl');
    const cells = smokeGrid();
    await expect(runStage(cells, common(out, { stopAfter: 2 }))).rejects.toBeInstanceOf(
      StoppedEarly,
    );
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.partial`)).toBe(true);

    const resumed = await runStage(cells, common(out));
    expect(resumed.resumedCells).toBe(2);
    expect(resumed.computedCells).toBe(2);
    expect(resumed.cellsSha256).toBe(SMOKE_CELLS_SHA256);
    expect(existsSync(`${out}.partial`)).toBe(false);

    const lines = readFileSync(out, 'utf8')
      .split('\n')
      .filter((l) => l.length > 0);
    const header = JSON.parse(lines[0] ?? '{}') as {
      sessions: unknown[];
      cellsSha256: string;
      cellListSha256: string;
      resumedCells: number;
    };
    expect(header.sessions).toHaveLength(2);
    expect(header.resumedCells).toBe(2);
    expect(header.cellsSha256).toBe(SMOKE_CELLS_SHA256);
    expect(header.cellListSha256).toBe(cellListSha256(cells));
    expect(parseRun(lines.join('\n'))).toHaveLength(4);
  }, 120_000);

  it('survives a truncated last line in the partial file (a crash mid-write)', async () => {
    const out = join(tmp(), 'smoke.jsonl');
    const cells = smokeGrid();
    await expect(runStage(cells, common(out, { stopAfter: 1 }))).rejects.toBeInstanceOf(
      StoppedEarly,
    );
    const { appendFileSync } = await import('node:fs');
    appendFileSync(`${out}.partial`, '{"type":"cell","index":1,"id":"trunc');
    const done = await runStage(cells, common(out));
    expect(done.resumedCells).toBe(1);
    expect(done.cellsSha256).toBe(SMOKE_CELLS_SHA256);
  }, 120_000);

  it('refuses to resume with a different cell list or different code, unless forced', async () => {
    const out = join(tmp(), 'smoke.jsonl');
    const cells = smokeGrid();
    await expect(runStage(cells, common(out, { stopAfter: 1 }))).rejects.toBeInstanceOf(
      StoppedEarly,
    );
    await expect(runStage(cells.slice(0, 2), common(out))).rejects.toThrow(/cellListSha256/);
    const other = { ...collectProvenance(1), codeSha256: 'f'.repeat(64) };
    await expect(runStage(cells, common(out, { provenance: other }))).rejects.toThrow(/codeSha256/);
    expect(existsSync(out)).toBe(false);
  }, 120_000);
});
