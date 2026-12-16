import type { RunStatus } from '@driftguard/core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { NotFoundError, ValidationError } from '../../src/index.js';
import type { CreateRunInput, FindBaselineInput, Run } from '../../src/index.js';
import { finishAll, newId, openWorld, setAttempt } from '../harness/index.js';
import type { World } from '../harness/index.js';

/**
 * Query catalogue (spec §5): Q2 reusable baseline, Q3 progress, Q7 errored attempts, Q9 runs for a PR,
 * Q13 history of a case; and RP7 (engine_version compatibility helper). Q1 and Q6 were done in M1b-1.
 */
let w: World;
let S: World['seed'];
beforeAll(async () => {
  w = await openWorld('rq', { cases: 3, repeats: 1 });
  S = w.seed;
});
afterAll(async () => {
  await w.close();
});

const base = (patch: Partial<CreateRunInput> = {}): CreateRunInput => ({
  projectId: S.projectId,
  datasetId: S.datasetId,
  agentVersionId: S.agentVersionId,
  mode: 'live',
  repeats: 1,
  trigger: 'manual',
  engineVersion: 'engine-test-1',
  ...patch,
});
const createRun = async (patch: Partial<CreateRunInput> = {}): Promise<Run> =>
  (await w.database.withTenant(S.orgId, (r) => r.runs.createRun(base(patch)))).run;
const transition = (id: string, to: RunStatus) =>
  w.database.withTenant(S.orgId, (r) => r.runs.transition(id, to));
async function complete(run: Run): Promise<void> {
  await finishAll(w.app, S.orgId, run.id);
  await transition(run.id, 'running');
  await transition(run.id, 'completed');
}
const newDataset = (name: string, keys: string[]) =>
  w.database.withTenant(S.orgId, async (r) => {
    const d = await r.datasets.create({ projectId: S.projectId, name });
    for (const key of keys) await r.cases.createRevision({ datasetId: d.id, key, input: { key } });
    return d.id;
  });

describe('Q2: reusable baseline', () => {
  it('returns the most recently FINISHED completed run that matches suite, agent version, mode and repeats', async () => {
    const datasetId = await newDataset('q2', ['a', 'b']);
    const vB = (
      await w.database.withTenant(S.orgId, (r) =>
        r.agentVersions.getOrCreate({
          agentId: S.agentId,
          config: { prompt: 'a different prompt', model: 'model-1' },
        }),
      )
    ).version;
    const r1 = await createRun({ datasetId, repeats: 2 });
    const r2 = await createRun({ datasetId, repeats: 5 });
    const r3 = await createRun({ datasetId, repeats: 3 }); // stays queued
    const r4 = await createRun({ datasetId, repeats: 3, mode: 'replay' });
    const r5 = await createRun({ datasetId, repeats: 3, agentVersionId: vB.id });
    const r6 = await createRun({ datasetId, repeats: 1 });
    const r7 = await createRun({ datasetId, repeats: 3 }); // will fail, and fail LAST
    // finish order (not creation order) decides: r2 first, then r1, r6, r4, r5
    for (const r of [r2, r1, r6, r4, r5]) await complete(r);
    await transition(r7.id, 'running');
    await transition(r7.id, 'failed');
    expect(r3.status).toBe('queued');

    const hash = r1.suiteHash;
    const find = (patch: Partial<FindBaselineInput> = {}) =>
      w.database.withTenant(S.orgId, (r) =>
        r.runs.findReusableBaseline({
          projectId: S.projectId,
          agentVersionId: S.agentVersionId,
          suiteHash: hash,
          mode: 'live',
          minRepeats: 2,
          ...patch,
        }),
      );
    expect((await find())?.id).toBe(r1.id); // r1 finished after r2
    expect((await find({ minRepeats: 3 }))?.id).toBe(r2.id); // r1 has only 2 repeats; r7 failed, r3 queued
    expect(await find({ minRepeats: 6 })).toBeNull();
    expect((await find({ minRepeats: 1 }))?.id).toBe(r6.id); // finished last among the live, vA, completed
    expect((await find({ mode: 'replay', minRepeats: 1 }))?.id).toBe(r4.id);
    expect((await find({ agentVersionId: vB.id, minRepeats: 1 }))?.id).toBe(r5.id);
    expect(await find({ suiteHash: 'f'.repeat(64) })).toBeNull();
  });

  it('is scoped to the project and the org', async () => {
    const datasetId = await newDataset('q2-scope', ['a']);
    const run = await createRun({ datasetId });
    await complete(run);
    const other = await w.database.withTenant(S.orgId, (r) =>
      r.projects.create({ slug: 'q2-other', name: 'Other' }),
    );
    const query = (projectId: string, orgId = S.orgId) =>
      w.database.withTenant(orgId, (r) =>
        r.runs.findReusableBaseline({
          projectId,
          agentVersionId: S.agentVersionId,
          suiteHash: run.suiteHash,
          mode: 'live',
          minRepeats: 1,
        }),
      );
    expect((await query(S.projectId))?.id).toBe(run.id);
    expect(await query(other.id)).toBeNull();
    expect(await query(S.projectId, newId())).toBeNull();
  });

  it('validates its input', async () => {
    const bad = w.database.withTenant(S.orgId, (r) =>
      r.runs.findReusableBaseline({
        projectId: 'nope',
        agentVersionId: S.agentVersionId,
        suiteHash: 'x',
        mode: 'live',
        minRepeats: 0,
      }),
    );
    await expect(bad).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('Q3 progress and Q7 errored attempts', () => {
  it('counts every status (zeros included), and lists errored attempts with their error kind, without output', async () => {
    const datasetId = await newDataset('q3', ['a', 'b', 'c']);
    const run = await createRun({ datasetId, repeats: 2 });
    const attempts = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
    expect(attempts).toHaveLength(6);
    const [a0, a1, a2, a3, , a5] = attempts.map((a) => a.id) as [
      string,
      string,
      string,
      string,
      string,
      string,
    ];
    await setAttempt(w.app, S.orgId, a0, { status: 'succeeded' });
    await setAttempt(w.app, S.orgId, a1, { status: 'succeeded' });
    await setAttempt(w.app, S.orgId, a2, {
      status: 'errored',
      errorKind: 'agent',
      errorMessage: 'boom',
    });
    await setAttempt(w.app, S.orgId, a3, { status: 'running' });
    await setAttempt(w.app, S.orgId, a5, {
      status: 'errored',
      errorKind: 'infra',
      errorMessage: 'timeout',
    });

    const progress = await w.database.withTenant(S.orgId, (r) => r.runAttempts.progress(run.id));
    expect(progress).toEqual({
      queued: 1,
      running: 1,
      succeeded: 2,
      errored: 2,
      canceled: 0,
      total: 6,
    });

    const errored = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listErrored(run.id));
    expect(errored.map((e) => [e.id, e.errorKind, e.errorMessage])).toEqual([
      [a2, 'agent', 'boom'],
      [a5, 'infra', 'timeout'],
    ]);
    expect(Object.keys(errored[0] ?? {}).sort()).toEqual(
      ['caseId', 'errorKind', 'errorMessage', 'finishedAt', 'id', 'repeatIndex', 'tries'].sort(),
    );
  });

  it('an untouched run is all queued; an unknown run has all zeros and no errored attempts', async () => {
    const datasetId = await newDataset('q3b', ['a', 'b']);
    const run = await createRun({ datasetId, repeats: 3 });
    expect(await w.database.withTenant(S.orgId, (r) => r.runAttempts.progress(run.id))).toEqual({
      queued: 6,
      running: 0,
      succeeded: 0,
      errored: 0,
      canceled: 0,
      total: 6,
    });
    const ghost = newId();
    expect(await w.database.withTenant(S.orgId, (r) => r.runAttempts.progress(ghost))).toEqual({
      queued: 0,
      running: 0,
      succeeded: 0,
      errored: 0,
      canceled: 0,
      total: 0,
    });
    expect(await w.database.withTenant(S.orgId, (r) => r.runAttempts.listErrored(ghost))).toEqual(
      [],
    );
  });
});

describe('Q9: runs for a pull request', () => {
  it('is newest first by (created_at, id) with the id breaking ties, and scoped to project and PR number', async () => {
    const datasetId = await newDataset('q9', ['a']);
    // two runs in ONE transaction share created_at (now() is the transaction start): the id must order them
    const [first, second] = await w.database.withTenant(S.orgId, async (r) => {
      const x = await r.runs.createRun(base({ datasetId, prNumber: 42 }));
      const y = await r.runs.createRun(base({ datasetId, prNumber: 42 }));
      return [x.run, y.run] as const;
    });
    expect(first.createdAt.getTime()).toBe(second.createdAt.getTime());
    const third = await createRun({ datasetId, prNumber: 42 });
    const otherPr = await createRun({ datasetId, prNumber: 43 });
    await createRun({ datasetId }); // no PR

    const p2 = await w.database.withTenant(S.orgId, async (r) => {
      const p = await r.projects.create({ slug: 'q9-p2', name: 'P2' });
      const d = await r.datasets.create({ projectId: p.id, name: 'd' });
      await r.cases.createRevision({ datasetId: d.id, key: 'k', input: { k: 1 } });
      const ag = await r.agents.create({ projectId: p.id, name: 'a' });
      const v = await r.agentVersions.getOrCreate({
        agentId: ag.id,
        config: { prompt: 'p', model: 'm' },
      });
      const run = await r.runs.createRun(
        base({ projectId: p.id, datasetId: d.id, agentVersionId: v.version.id, prNumber: 42 }),
      );
      return { projectId: p.id, runId: run.run.id };
    });

    const list = (projectId: string, pr: number, limit?: number) =>
      w.database.withTenant(S.orgId, (r) =>
        r.runs.listForPr(projectId, pr, limit === undefined ? {} : { limit }),
      );
    expect((await list(S.projectId, 42)).map((r) => r.id)).toEqual([third.id, second.id, first.id]);
    expect((await list(S.projectId, 42, 2)).map((r) => r.id)).toEqual([third.id, second.id]);
    expect((await list(S.projectId, 43)).map((r) => r.id)).toEqual([otherPr.id]);
    expect((await list(p2.projectId, 42)).map((r) => r.id)).toEqual([p2.runId]);
    expect(await list(S.projectId, 999)).toEqual([]);
  });

  it('validates PR number and limit', async () => {
    for (const [pr, limit] of [
      [0, 10],
      [-1, 10],
      [1.5, 10],
      [1, 0],
      [1, 201],
    ] as const) {
      await expect(
        w.database.withTenant(S.orgId, (r) => r.runs.listForPr(S.projectId, pr, { limit })),
      ).rejects.toBeInstanceOf(ValidationError);
    }
  });
});

describe('Q13: history of one case across runs', () => {
  it('lists that case only, newest first by (created_at, id), without output, honouring limit', async () => {
    const datasetId = await newDataset('q13', ['a', 'b']);
    const caseA = (await w.database.withTenant(S.orgId, (r) => r.cases.listLatest(datasetId)))[0];
    expect(caseA?.key).toBe('a');
    const run1 = await createRun({ datasetId, repeats: 1 });
    const run2 = await createRun({ datasetId, repeats: 2 });
    const run3 = await createRun({ datasetId, repeats: 2 });
    const attemptsOf = async (run: Run) =>
      (await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id))).filter(
        (a) => a.caseId === caseA?.id,
      );
    const [a1, a2, a3] = [await attemptsOf(run1), await attemptsOf(run2), await attemptsOf(run3)];
    // Hand-derived: runs were created in separate transactions (later run = later created_at); inside a run
    // the attempts share created_at and ids ascend with repeat_index, so id DESC puts repeat 1 before 0.
    const expected = [a3[1], a3[0], a2[1], a2[0], a1[0]].map((a) => a?.id);

    const history = await w.database.withTenant(S.orgId, (r) =>
      r.runAttempts.historyForCase(caseA?.id ?? ''),
    );
    expect(history.map((h) => h.id)).toEqual(expected);
    expect(history.every((h) => h.caseId === caseA?.id)).toBe(true);
    expect(Object.keys(history[0] ?? {}).sort()).toEqual(
      [
        'caseId',
        'costUsd',
        'createdAt',
        'errorKind',
        'finishedAt',
        'id',
        'latencyMs',
        'repeatIndex',
        'runId',
        'status',
      ].sort(),
    );
    const limited = await w.database.withTenant(S.orgId, (r) =>
      r.runAttempts.historyForCase(caseA?.id ?? '', { limit: 3 }),
    );
    expect(limited.map((h) => h.id)).toEqual(expected.slice(0, 3));
    expect(
      await w.database.withTenant(S.orgId, (r) => r.runAttempts.historyForCase(newId())),
    ).toEqual([]);
  });
});

describe('RP7: engine_version is stored and surfaced by the compatibility helper', () => {
  it('reports engine, suite and dataset compatibility of two runs', async () => {
    const datasetId = await newDataset('rp7', ['a', 'b']);
    const base1 = await createRun({ datasetId, engineVersion: 'engine-1' });
    const same = await createRun({ datasetId, engineVersion: 'engine-1', repeats: 3 });
    const newer = await createRun({ datasetId, engineVersion: 'engine-2' });
    expect(newer.engineVersion).toBe('engine-2');

    const check = (a: string, b: string) =>
      w.database.withTenant(S.orgId, (r) => r.runs.checkCompatibility(a, b));
    expect(await check(base1.id, same.id)).toEqual({
      sameDataset: true,
      sameSuite: true,
      engineVersionMatch: true,
      baselineEngineVersion: 'engine-1',
      candidateEngineVersion: 'engine-1',
    });
    expect(await check(base1.id, newer.id)).toMatchObject({
      sameDataset: true,
      sameSuite: true,
      engineVersionMatch: false,
      baselineEngineVersion: 'engine-1',
      candidateEngineVersion: 'engine-2',
    });

    // a revised case: still the same dataset, no longer the same suite
    await w.database.withTenant(S.orgId, (r) =>
      r.cases.createRevision({ datasetId, key: 'a', input: { key: 'a', changed: true } }),
    );
    const revised = await createRun({ datasetId, engineVersion: 'engine-1' });
    expect(await check(base1.id, revised.id)).toMatchObject({
      sameDataset: true,
      sameSuite: false,
    });

    // another dataset
    const otherDs = await newDataset('rp7-other', ['a', 'b']);
    const elsewhere = await createRun({ datasetId: otherDs, engineVersion: 'engine-1' });
    expect(await check(base1.id, elsewhere.id)).toMatchObject({ sameDataset: false });
  });

  it('throws NotFoundError when either run does not exist', async () => {
    const run = await createRun();
    for (const [a, b] of [
      [run.id, newId()],
      [newId(), run.id],
    ] as const) {
      await expect(
        w.database.withTenant(S.orgId, (r) => r.runs.checkCompatibility(a, b)),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
  });
});
