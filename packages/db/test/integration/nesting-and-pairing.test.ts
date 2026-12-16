import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it } from 'vitest';

import type { CaseScore, CreateRunInput, PairedCaseScore, Run } from '../../src/index.js';
import {
  newId,
  openWorld,
  pgError,
  rawTenantTx,
  scoreAttempt,
  setAttempt,
} from '../harness/index.js';
import type { World } from '../harness/index.js';

/**
 * Spec §1, §8.3 "Nesting and pairing", RP6. Repeats are nested inside a case: the only stats-facing read is
 * the per-case aggregate (Q4), and Q5 pairs two runs on case id. The fixture below is worked out by hand
 * in the comments; nothing is generated.
 */
let w: World;
let S: World['seed'];
beforeAll(async () => {
  w = await openWorld('np', { cases: 1, repeats: 1 });
  S = w.seed;
});
afterAll(async () => {
  await w.close();
});

const runInput = (datasetId: string, patch: Partial<CreateRunInput> = {}): CreateRunInput => ({
  projectId: S.projectId,
  datasetId,
  agentVersionId: S.agentVersionId,
  mode: 'live',
  repeats: 3,
  trigger: 'manual',
  engineVersion: 'engine-test-1',
  ...patch,
});
const createRun = async (datasetId: string, patch: Partial<CreateRunInput> = {}): Promise<Run> =>
  (await w.database.withTenant(S.orgId, (r) => r.runs.createRun(runInput(datasetId, patch)))).run;

const newCase = (
  datasetId: string,
  key: string,
  extra: {
    gateMode?: 'statistical' | 'hard';
    tags?: string[];
    input?: Record<string, unknown>;
  } = {},
) =>
  w.database.withTenant(
    S.orgId,
    async (r) =>
      (
        await r.cases.createRevision({
          datasetId,
          key,
          input: { key, ...(extra.input ?? {}) },
          checks: [
            { name: 'exact_match', kind: 'exact_match' },
            { name: 'contains', kind: 'contains' },
          ],
          ...(extra.gateMode === undefined ? {} : { gateMode: extra.gateMode }),
          ...(extra.tags === undefined ? {} : { tags: extra.tags }),
        })
      ).case.id,
  );
const newDataset = (name: string) =>
  w.database.withTenant(
    S.orgId,
    async (r) => (await r.datasets.create({ projectId: S.projectId, name })).id,
  );

/** One repeat of one case: succeeded with scores per check, or errored (the check results are error rows). */
type Repeat = Record<string, number> | 'error';
/** Writes the outcome of every repeat (index = repeat_index) of the listed cases. */
async function fill(run: Run, plan: Record<string, Repeat[]>): Promise<void> {
  const attempts = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
  for (const a of attempts) {
    const outcome = plan[a.caseId]?.[a.repeatIndex];
    if (outcome === undefined)
      throw new Error(`no plan for case ${a.caseId} repeat ${String(a.repeatIndex)}`);
    if (outcome === 'error') {
      await setAttempt(w.app, S.orgId, a.id, {
        status: 'errored',
        errorKind: 'agent',
        errorMessage: 'agent error',
      });
      await scoreAttempt(w.database, S.orgId, a.id, 'exact_match', null);
    } else {
      await setAttempt(w.app, S.orgId, a.id, { status: 'succeeded' });
      for (const [check, score] of Object.entries(outcome)) {
        await scoreAttempt(w.database, S.orgId, a.id, check, score);
      }
    }
  }
}
const perCase = (runId: string, check: string, tag?: string) =>
  w.database.withTenant(S.orgId, (r) =>
    r.scores.perCase(runId, check, tag === undefined ? {} : { tag }),
  );
const paired = (a: string, b: string, check: string, tag?: string) =>
  w.database.withTenant(S.orgId, (r) =>
    r.scores.paired(a, b, check, tag === undefined ? {} : { tag }),
  );
const progress = (runId: string) =>
  w.database.withTenant(S.orgId, (r) => r.runAttempts.progress(runId));

describe('hand-computed fixture: five cases x three repeats', () => {
  let ids: Record<'c1' | 'c2' | 'c3' | 'c4' | 'c5', string>;
  let baseline: Run;
  let candidate: Run;

  beforeAll(async () => {
    const ds = await newDataset('np-fixture');
    ids = {
      c1: await newCase(ds, 'c1'),
      c2: await newCase(ds, 'c2'),
      c3: await newCase(ds, 'c3'),
      c4: await newCase(ds, 'c4'),
      c5: await newCase(ds, 'c5', { gateMode: 'hard' }),
    };
    baseline = await createRun(ds);
    // exact_match per repeat (E), contains (T). Means worked out by hand:
    //   c1: E = 1, 0, 1        -> mean 2/3, n 3     T = 0, 0, 0 -> mean 0, n 3
    //   c2: E = .25, .75, .5   -> mean 0.5, n 3     T = 1, 1, 1 -> mean 1, n 3
    //   c3: repeat 0 errored (its E result is status 'error', no score), E = 1, 0 on repeats 1, 2
    //                          -> mean 0.5, n 2 (the errored repeat is not a 0)
    //   c4: all three repeats errored -> no ok score at all -> no Q4 row
    //   c5: HARD; E = 0, 0, 0  -> never in Q4
    await fill(baseline, {
      [ids.c1]: [
        { exact_match: 1, contains: 0 },
        { exact_match: 0, contains: 0 },
        { exact_match: 1, contains: 0 },
      ],
      [ids.c2]: [
        { exact_match: 0.25, contains: 1 },
        { exact_match: 0.75, contains: 1 },
        { exact_match: 0.5, contains: 1 },
      ],
      [ids.c3]: ['error', { exact_match: 1 }, { exact_match: 0 }],
      [ids.c4]: ['error', 'error', 'error'],
      [ids.c5]: [{ exact_match: 0 }, { exact_match: 0 }, { exact_match: 0 }],
    });
    candidate = await createRun(ds);
    //   c1: E = 1, 1, 1 -> 1     c2: E = .5, .5, .5 -> 0.5     c3: E = 1, 1, 0 -> 2/3, n 3
    //   c4: E = 1, 1, 1 -> 1 (it worked in the candidate)       c5: E = 1, 1, 1 (hard)
    await fill(candidate, {
      [ids.c1]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
      [ids.c2]: [{ exact_match: 0.5 }, { exact_match: 0.5 }, { exact_match: 0.5 }],
      [ids.c3]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 0 }],
      [ids.c4]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
      [ids.c5]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
    });
  });

  it('Q4: one row per case with the mean and the number of repeats it averages; hard cases and errored repeats excluded', async () => {
    const rows = await perCase(baseline.id, 'exact_match');
    expect(rows.map((r) => r.caseId)).toEqual([ids.c1, ids.c2, ids.c3]); // c4: no ok score; c5: hard
    expect(rows[0]?.mean).toBeCloseTo(2 / 3, 12);
    expect(rows[0]?.nRepeats).toBe(3);
    expect(rows[1]).toEqual({ caseId: ids.c2, mean: 0.5, nRepeats: 3 });
    expect(rows[2]).toEqual({ caseId: ids.c3, mean: 0.5, nRepeats: 2 });
  });

  it('Q4 is per check', async () => {
    expect(await perCase(baseline.id, 'contains')).toEqual([
      { caseId: ids.c1, mean: 0, nRepeats: 3 },
      { caseId: ids.c2, mean: 1, nRepeats: 3 },
    ]);
    expect(await perCase(baseline.id, 'no_such_check')).toEqual([]);
    expect(await perCase(newId(), 'exact_match')).toEqual([]);
  });

  it('errored attempts are retained and counted: Q3 and Q7 see the 4 errors Q4 leaves out', async () => {
    expect(await progress(baseline.id)).toEqual({
      queued: 0,
      running: 0,
      succeeded: 11,
      errored: 4,
      canceled: 0,
      total: 15,
    });
    const errored = await w.database.withTenant(S.orgId, (r) =>
      r.runAttempts.listErrored(baseline.id),
    );
    expect(errored.map((e) => e.caseId).sort()).toEqual([ids.c3, ids.c4, ids.c4, ids.c4].sort());
  });

  it('Q5: pairs on case id; a case with no ok score on one side is one-sided (informative missingness)', async () => {
    const result = await paired(baseline.id, candidate.id, 'exact_match');
    const byCase = new Map(result.items.map((i) => [i.caseId, i]));
    expect(byCase.get(ids.c1)?.baseline?.mean).toBeCloseTo(2 / 3, 12);
    expect(byCase.get(ids.c1)?.candidate).toEqual({ mean: 1, nRepeats: 3 });
    expect(byCase.get(ids.c2)).toEqual({
      caseId: ids.c2,
      baseline: { mean: 0.5, nRepeats: 3 },
      candidate: { mean: 0.5, nRepeats: 3 },
    });
    expect(byCase.get(ids.c3)?.baseline).toEqual({ mean: 0.5, nRepeats: 2 });
    expect(byCase.get(ids.c3)?.candidate?.mean).toBeCloseTo(2 / 3, 12);
    // c4 is in both manifests, but every baseline repeat errored: Q5 shows it as candidate-only.
    expect(byCase.get(ids.c4)).toEqual({
      caseId: ids.c4,
      baseline: null,
      candidate: { mean: 1, nRepeats: 3 },
    });
    expect(byCase.has(ids.c5)).toBe(false); // hard
    expect([result.nPaired, result.nBaselineOnly, result.nCandidateOnly]).toEqual([3, 0, 1]);
    expect(result.items).toHaveLength(4);
  });

  it('a changed case revision appears as unpaired: old id baseline-only, new id candidate-only', async () => {
    const ds = await w.database.withTenant(
      S.orgId,
      async (r) => (await r.cases.get(ids.c2))?.datasetId ?? '',
    );
    const c2v2 = await newCase(ds, 'c2', { input: { changed: true } });
    expect(c2v2).not.toBe(ids.c2);
    const revised = await createRun(ds);
    await fill(revised, {
      [ids.c1]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
      [c2v2]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
      [ids.c3]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
      [ids.c4]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
      [ids.c5]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }],
    });
    const result = await paired(baseline.id, revised.id, 'exact_match');
    const one = (side: 'baseline' | 'candidate') =>
      result.items.filter(
        (i) => i[side] !== null && i[side === 'baseline' ? 'candidate' : 'baseline'] === null,
      );
    expect(one('baseline').map((i) => i.caseId)).toEqual([ids.c2]);
    expect(
      one('candidate')
        .map((i) => i.caseId)
        .sort(),
    ).toEqual([c2v2, ids.c4].sort());
    expect(result.nPaired).toBe(2); // c1, c3
  });
});

describe('RP6: pairing on suite_hash', () => {
  it('equal suite_hash gives no unpaired case; after one case is revised, exactly one on each side', async () => {
    const ds = await newDataset('np-rp6');
    const k = [await newCase(ds, 'k1'), await newCase(ds, 'k2'), await newCase(ds, 'k3')] as const;
    const everyOk = (cases: readonly string[]) =>
      Object.fromEntries(cases.map((c) => [c, [{ exact_match: 1 }, { exact_match: 0 }]]));
    const x = await createRun(ds, { repeats: 2 });
    const y = await createRun(ds, { repeats: 2 });
    expect(x.suiteHash).toBe(y.suiteHash);
    await fill(x, everyOk(k));
    await fill(y, everyOk(k));
    const same = await paired(x.id, y.id, 'exact_match');
    expect([same.nPaired, same.nBaselineOnly, same.nCandidateOnly]).toEqual([3, 0, 0]);
    expect(same.items.every((i) => i.baseline !== null && i.candidate !== null)).toBe(true);

    const k1v2 = await newCase(ds, 'k1', { input: { changed: true } });
    const z = await createRun(ds, { repeats: 2 });
    expect(z.suiteHash).not.toBe(x.suiteHash);
    await fill(z, everyOk([k1v2, k[1], k[2]]));
    const diff = await paired(x.id, z.id, 'exact_match');
    expect([diff.nPaired, diff.nBaselineOnly, diff.nCandidateOnly]).toEqual([2, 1, 1]);
    expect(diff.items.filter((i) => i.candidate === null).map((i) => i.caseId)).toEqual([k[0]]);
    expect(diff.items.filter((i) => i.baseline === null).map((i) => i.caseId)).toEqual([k1v2]);
  });
});

describe('informative missingness: Q5 alone cannot see an increase in errors', () => {
  it('equal means with fewer ok repeats look unchanged; Q3 shows the errors (Q5 must never be the sole verdict input)', async () => {
    const ds = await newDataset('np-missing');
    const e = await newCase(ds, 'e');
    const base = await createRun(ds);
    const cand = await createRun(ds);
    await fill(base, { [e]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 1 }] });
    await fill(cand, { [e]: [{ exact_match: 1 }, 'error', 'error'] });
    const result = await paired(base.id, cand.id, 'exact_match');
    expect(result.items).toEqual([
      { caseId: e, baseline: { mean: 1, nRepeats: 3 }, candidate: { mean: 1, nRepeats: 1 } },
    ]);
    expect((await progress(base.id)).errored).toBe(0);
    expect((await progress(cand.id)).errored).toBe(2);
  });
});

describe('the unit of analysis is the case', () => {
  it('(run, case, repeat_index) is unique', async () => {
    const ds = await newDataset('np-unique');
    await newCase(ds, 'u');
    const run = await createRun(ds, { repeats: 2 });
    const [first] = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
    const err = await pgError(() =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status)
          VALUES (${S.orgId}, ${newId()}, ${run.id}, ${first?.caseId ?? ''}, ${first?.repeatIndex ?? 0}, 'queued')`),
      ),
    );
    expect(err?.code).toBe('23505');
    expect(err?.constraint).toBe('run_attempts_org_run_case_repeat_unique');
  });

  it('the stats-facing types expose no attempt-level data', async () => {
    expectTypeOf<CaseScore>().toEqualTypeOf<{ caseId: string; mean: number; nRepeats: number }>();
    expectTypeOf<PairedCaseScore>().toEqualTypeOf<{
      caseId: string;
      baseline: { mean: number; nRepeats: number } | null;
      candidate: { mean: number; nRepeats: number } | null;
    }>();

    const ds = await newDataset('np-shape');
    const c = await newCase(ds, 's');
    const a = await createRun(ds);
    const b = await createRun(ds);
    for (const run of [a, b])
      await fill(run, { [c]: [{ exact_match: 1 }, { exact_match: 1 }, { exact_match: 0 }] });
    const rows = await perCase(a.id, 'exact_match');
    expect(Object.keys(rows[0] ?? {}).sort()).toEqual(['caseId', 'mean', 'nRepeats']);
    const p = await paired(a.id, b.id, 'exact_match');
    expect(Object.keys(p).sort()).toEqual(['items', 'nBaselineOnly', 'nCandidateOnly', 'nPaired']);
    expect(Object.keys(p.items[0] ?? {}).sort()).toEqual(['baseline', 'candidate', 'caseId']);
    expect(Object.keys(p.items[0]?.baseline ?? {}).sort()).toEqual(['mean', 'nRepeats']);
    const methods = await w.database.withTenant(S.orgId, (r) =>
      Promise.resolve(Object.keys(r.scores)),
    );
    expect(methods.sort()).toEqual(['hardGateFindings', 'paired', 'perCase']);
  });
});
