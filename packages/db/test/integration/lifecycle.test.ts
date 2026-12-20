import type { RunStatus } from '@driftguard/core';
import { RUN_STATUSES } from '@driftguard/core';
import { sql } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  IllegalTransitionError,
  ManifestInvariantError,
  NotFoundError,
  ValidationError,
} from '../../src/index.js';
import type { Run } from '../../src/index.js';
import { GLOBAL_TABLE_NAMES, TABLES } from '../harness/index.js';
import {
  newId,
  openWorld,
  pgError,
  rawTenantTx,
  setAttempt,
  waitForLockWaiters,
} from '../harness/index.js';
import type { AttemptStatusValue, World } from '../harness/index.js';

/**
 * Spec §8.3 "Lifecycle": the app role cannot DELETE; as owner RESTRICT blocks deleting a parent with children;
 * completed runs reject repository updates. The run state machine (runs.transition) is compare-and-set.
 *
 * Legal transitions: queued -> running | canceled; running -> completed | failed | canceled.
 * Everything else, including "to the state it is already in", is illegal.
 * Completion invariant (completed only): the manifest is sealed (count(run_attempts) = planned_attempts =
 * count(distinct case) x repeats) AND no attempt is non-terminal (queued or running).
 * queued -> running checks the sealed manifest. failed and canceled are never blocked by any invariant.
 */
let w: World;
let S: World['seed'];
let seq = 0;
beforeAll(async () => {
  w = await openWorld('life', { cases: 1, repeats: 1 });
  S = w.seed;
});
afterAll(async () => {
  await w.close();
});

async function freshRun(world: World = w, repeats = 2, cases = 2): Promise<Run> {
  const s = world.seed;
  return world.database.withTenant(s.orgId, async (r) => {
    const d = await r.datasets.create({ projectId: s.projectId, name: `life-${String(seq++)}` });
    for (let i = 0; i < cases; i++) {
      await r.cases.createRevision({ datasetId: d.id, key: `k${String(i)}`, input: { i } });
    }
    return (
      await r.runs.createRun({
        projectId: s.projectId,
        datasetId: d.id,
        agentVersionId: s.agentVersionId,
        mode: 'live',
        repeats,
        trigger: 'manual',
        engineVersion: 'engine-test-1',
      })
    ).run;
  });
}
const go = (run: Run, to: RunStatus, error?: string, world: World = w) =>
  world.database.withTenant(world.seed.orgId, (r) =>
    r.runs.transition(run.id, to, error === undefined ? {} : { error }),
  );
const read = (run: Run, world: World = w) =>
  world.database.withTenant(world.seed.orgId, (r) => r.runs.get(run.id));
const settleAttempts = async (
  run: Run,
  status: AttemptStatusValue = 'succeeded',
  world: World = w,
) => {
  await rawTenantTx(world.app, world.seed.orgId, async (tx) => {
    await tx.execute(sql`UPDATE run_attempts SET status = ${status} WHERE run_id = ${run.id}`);
  });
};

describe('as the app role, nothing can be deleted or truncated', () => {
  it.each(TABLES)('DELETE FROM %s fails with 42501 (privilege)', async (table) => {
    const err = await pgError(() =>
      rawTenantTx(w.app, S.orgId, (tx) => tx.execute(sql.raw(`DELETE FROM ${table}`))),
    );
    expect(err?.code).toBe('42501');
  });

  it.each(TABLES)('TRUNCATE %s fails with 42501', async (table) => {
    const err = await pgError(() => w.app.query(`TRUNCATE ${table}`));
    expect(err?.code).toBe('42501');
  });
});

describe('as the owner, RESTRICT blocks deleting a parent that has children', () => {
  it.each([
    ['orgs', 'id', () => S.orgId],
    ['projects', 'id', () => S.projectId],
    ['datasets', 'id', () => S.datasetId],
    ['cases', 'id', () => S.caseIds[0] ?? ''],
    ['agents', 'id', () => S.agentId],
    ['agent_versions', 'id', () => S.agentVersionId],
    ['runs', 'id', () => S.runId],
    ['run_attempts', 'id', () => S.attemptId],
  ] as const)('DELETE FROM %s is refused by the foreign key (23503)', async (table, col, id) => {
    const err = await pgError(() =>
      w.owner.query(`DELETE FROM ${table} WHERE ${col} = $1`, [id()]),
    );
    expect(err?.code).toBe('23503');
    expect(err?.message).toMatch(/violates foreign key constraint/);
  });

  it('every tenant foreign key is declared ON DELETE RESTRICT (Postgres reports RESTRICT as 23503, like NO ACTION, so the code alone cannot tell)', async () => {
    // Registered global tables (GLOBAL_TABLES) are exempt: their foreign keys, including the two ON DELETE CASCADE
    // ones, are pinned exactly by tenant-meta.test.ts.
    const { rows } = await w.owner.query<{ conname: string; confdeltype: string }>(
      `SELECT con.conname, con.confdeltype FROM pg_constraint con JOIN pg_class c ON c.oid = con.conrelid
       WHERE con.contype = 'f' AND con.connamespace = 'public'::regnamespace AND c.relname <> ALL ($1::text[])`,
      [GLOBAL_TABLE_NAMES],
    );
    expect(rows.length).toBeGreaterThan(8);
    expect(rows.filter((r) => r.confdeltype !== 'r').map((r) => r.conname)).toEqual([]);
  });

  it('a childless row can be deleted by the owner (the refusals above are RESTRICT, not a missing privilege)', async () => {
    const run = await freshRun();
    await w.owner.query('DELETE FROM run_attempts WHERE run_id = $1', [run.id]);
    await expect(w.owner.query('DELETE FROM runs WHERE id = $1', [run.id])).resolves.toBeDefined();
  });
});

describe('the run state machine: every (from, to) pair', () => {
  const LEGAL = new Set([
    'queued>running',
    'queued>canceled',
    'running>completed',
    'running>failed',
    'running>canceled',
  ]);

  async function runIn(state: RunStatus): Promise<Run> {
    const run = await freshRun();
    if (state === 'queued') return run;
    if (state === 'canceled') {
      await go(run, 'canceled');
      return run;
    }
    await go(run, 'running');
    if (state === 'completed') await settleAttempts(run);
    if (state !== 'running') await go(run, state);
    return run;
  }

  const pairs = RUN_STATUSES.flatMap((from) => RUN_STATUSES.map((to) => [from, to] as const));
  it.each(pairs)('%s -> %s', async (from, to) => {
    const run = await runIn(from);
    if (to === 'completed') await settleAttempts(run); // satisfy the completion invariant; legality is the subject
    const before = await read(run);
    if (LEGAL.has(`${from}>${to}`)) {
      const after = await go(run, to);
      expect(after.status).toBe(to);
    } else {
      const err = await go(run, to).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(IllegalTransitionError);
      expect((err as IllegalTransitionError).from).toBe(from);
      expect((err as IllegalTransitionError).to).toBe(to);
      expect(await read(run)).toEqual(before); // nothing changed
    }
  });

  it('same-state transitions are rejected, never treated as a no-op', async () => {
    const run = await freshRun();
    await expect(go(run, 'queued')).rejects.toBeInstanceOf(IllegalTransitionError);
    await go(run, 'running');
    await expect(go(run, 'running')).rejects.toBeInstanceOf(IllegalTransitionError);
  });

  it('an unknown run is NotFoundError, distinct from the other two', async () => {
    const err = await w.database
      .withTenant(S.orgId, (r) => r.runs.transition(newId(), 'running'))
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFoundError);
    expect(err).not.toBeInstanceOf(IllegalTransitionError);
    expect(err).not.toBeInstanceOf(ManifestInvariantError);
  });
});

describe('timestamps, error text and validation', () => {
  it('sets started_at on running and finished_at on a terminal state, with the database clock', async () => {
    const run = await freshRun();
    expect([run.startedAt, run.finishedAt]).toEqual([null, null]);
    const running = await go(run, 'running');
    expect(running.startedAt).toBeInstanceOf(Date);
    expect(running.finishedAt).toBeNull();
    await settleAttempts(run);
    const done = await go(run, 'completed');
    expect(done.finishedAt).toBeInstanceOf(Date);
    expect(done.startedAt?.getTime()).toBe(running.startedAt?.getTime());
    expect(done.error).toBeNull();
  });

  it('canceling a queued run sets finished_at but never started_at', async () => {
    const run = await freshRun();
    const canceled = await go(run, 'canceled');
    expect(canceled.startedAt).toBeNull();
    expect(canceled.finishedAt).toBeInstanceOf(Date);
  });

  it('stores an error message on failed and canceled, and refuses one on other states', async () => {
    const a = await freshRun();
    await go(a, 'running');
    expect((await go(a, 'failed', 'the agent crashed')).error).toBe('the agent crashed');
    const b = await freshRun();
    expect((await go(b, 'canceled', 'user pressed cancel')).error).toBe('user pressed cancel');

    const c = await freshRun();
    await expect(go(c, 'running', 'why?')).rejects.toBeInstanceOf(ValidationError);
    expect((await read(c))?.status).toBe('queued');
    for (const bad of ['x'.repeat(10_001), 'a\u0000b', 'a\uD800b', '']) {
      await expect(go(c, 'canceled', bad)).rejects.toBeInstanceOf(ValidationError);
    }
    expect((await read(c))?.status).toBe('queued');
  });

  it('rejects an invalid target status', async () => {
    const run = await freshRun();
    await expect(go(run, 'finished' as RunStatus)).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('completion invariant (spec §3.3.4)', () => {
  it('completed is refused while any attempt is queued or running, and the run stays running', async () => {
    for (const nonTerminal of ['queued', 'running'] as const) {
      const run = await freshRun();
      await go(run, 'running');
      const attempts = await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id));
      await settleAttempts(run);
      await setAttempt(w.app, S.orgId, attempts[0]?.id ?? '', { status: nonTerminal });
      const err = await go(run, 'completed').catch((e: unknown) => e);
      expect(err, nonTerminal).toBeInstanceOf(ManifestInvariantError);
      expect((err as ManifestInvariantError).reason).toBe('attempts_not_terminal');
      expect((await read(run))?.status).toBe('running');
    }
  });

  it('completed is allowed when every attempt is terminal: succeeded, errored and canceled may be mixed', async () => {
    const run = await freshRun(w, 2, 2); // 4 attempts
    await go(run, 'running');
    const ids = (await w.database.withTenant(S.orgId, (r) => r.runAttempts.listByRun(run.id))).map(
      (a) => a.id,
    );
    await setAttempt(w.app, S.orgId, ids[0] ?? '', { status: 'succeeded' });
    await setAttempt(w.app, S.orgId, ids[1] ?? '', { status: 'errored', errorKind: 'agent' });
    await setAttempt(w.app, S.orgId, ids[2] ?? '', { status: 'canceled' });
    await setAttempt(w.app, S.orgId, ids[3] ?? '', { status: 'succeeded' });
    expect((await go(run, 'completed')).status).toBe('completed');
  });

  it('failed and canceled are always allowed from a legal state, even with non-terminal attempts', async () => {
    const a = await freshRun();
    await go(a, 'running');
    expect((await go(a, 'failed')).status).toBe('failed'); // all attempts still queued
    const b = await freshRun();
    await go(b, 'running');
    expect((await go(b, 'canceled')).status).toBe('canceled');
  });
});

/**
 * Runs the calls while ANOTHER transaction holds a row lock on the run, so that every call has already read the
 * run (still `queued`) and then blocks at its UPDATE; releasing the lock lets them proceed one after the other.
 * That is a deterministic overlap. Without it, whether two concurrent calls overlap depends on timing, and a
 * call that starts after the other finished legitimately sees the new status (running -> canceled is legal).
 */
async function raceOnLockedRun<T>(
  run: Run,
  calls: (() => Promise<T>)[],
): Promise<PromiseSettledResult<T>[]> {
  let pending: Promise<PromiseSettledResult<T>[]> = Promise.resolve([]);
  await rawTenantTx(w.app, S.orgId, async (tx) => {
    await tx.execute(sql`SELECT id FROM runs WHERE id = ${run.id} FOR UPDATE`);
    pending = Promise.allSettled(calls.map((call) => call()));
    await waitForLockWaiters(
      w.app,
      calls.length,
      'the racing transitions should all be blocked at their compare-and-set UPDATE',
    );
  });
  return pending;
}

describe('compare-and-set under concurrency (deterministic overlap)', () => {
  it('two simultaneous queued -> running: exactly one wins, the other is a concurrent IllegalTransitionError', async () => {
    const run = await freshRun();
    const outcomes = await raceOnLockedRun(run, [
      () => go(run, 'running'),
      () => go(run, 'running'),
    ]);
    expect(outcomes.filter((o) => o.status === 'fulfilled')).toHaveLength(1);
    const rejected = outcomes.filter((o) => o.status === 'rejected');
    expect(rejected).toHaveLength(1);
    const error = rejected[0]?.reason as IllegalTransitionError;
    expect(error).toBeInstanceOf(IllegalTransitionError);
    expect([error.concurrent, error.from, error.to]).toEqual([true, 'running', 'running']);
    expect((await read(run))?.status).toBe('running');
  });

  it('running vs canceled from the same read: exactly one wins, the loser is told, and the stored state is the winner', async () => {
    for (let i = 0; i < 3; i++) {
      const run = await freshRun();
      const [toRunning, toCanceled] = (await raceOnLockedRun(run, [
        () => go(run, 'running'),
        () => go(run, 'canceled'),
      ])) as [PromiseSettledResult<unknown>, PromiseSettledResult<unknown>];
      const wins = [toRunning, toCanceled].filter((o) => o.status === 'fulfilled');
      expect(wins).toHaveLength(1);
      const winner = toRunning.status === 'fulfilled' ? 'running' : 'canceled';
      const loser = (winner === 'running' ? toCanceled : toRunning) as PromiseRejectedResult;
      expect(loser.reason).toBeInstanceOf(IllegalTransitionError);
      expect((loser.reason as IllegalTransitionError).concurrent).toBe(true);
      expect((loser.reason as IllegalTransitionError).from).toBe(winner);
      const stored = await read(run);
      expect(stored?.status).toBe(winner);
      // a canceled run was never started
      if (winner === 'canceled') expect(stored?.startedAt).toBeNull();
    }
  });

  it('without a lock the same two calls may or may not overlap: whatever happens, the stored state is a legal result', async () => {
    const run = await freshRun();
    const outcomes = await Promise.allSettled([go(run, 'running'), go(run, 'canceled')]);
    const stored = await read(run);
    expect(outcomes.filter((o) => o.status === 'fulfilled').length).toBeGreaterThanOrEqual(1);
    // both succeeding means they did not overlap: running, then canceled (the reverse is illegal)
    if (outcomes.every((o) => o.status === 'fulfilled')) expect(stored?.status).toBe('canceled');
    for (const o of outcomes) {
      if (o.status === 'rejected') expect(o.reason).toBeInstanceOf(IllegalTransitionError);
    }
  });
});

describe('completed runs reject repository updates', () => {
  it('every further transition is refused and the stored run is unchanged', async () => {
    const run = await freshRun();
    await go(run, 'running');
    await settleAttempts(run);
    await go(run, 'completed');
    const before = await read(run);
    for (const to of RUN_STATUSES) {
      await expect(go(run, to), to).rejects.toBeInstanceOf(IllegalTransitionError);
    }
    expect(await read(run)).toEqual(before);
  });

  it('is a repository rule only: the app role still holds UPDATE (status) by privilege (D8, accepted residual)', async () => {
    const run = await freshRun();
    await go(run, 'running');
    await settleAttempts(run);
    await go(run, 'completed');
    const err = await pgError(() =>
      rawTenantTx(w.app, S.orgId, (tx) =>
        tx.execute(sql`UPDATE runs SET status = 'running' WHERE id = ${run.id}`),
      ),
    );
    expect(err).toBeNull();
  });
});

describe('manifest invariant when the manifest has been tampered with (owner role)', () => {
  let t: World;
  beforeAll(async () => {
    t = await openWorld('life-tamper', { cases: 1, repeats: 1 });
    t.db.allowAuditViolations('lifecycle: tamper tests break the sealed manifest on purpose');
  });
  afterAll(async () => {
    await t.close();
  });
  const addAttempt = (run: Run) =>
    t.owner.query(
      `INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status)
       SELECT org_id, $2, run_id, case_id, 9, 'queued' FROM run_attempts WHERE run_id = $1 LIMIT 1`,
      [run.id, newId()],
    );

  it('queued -> running is refused when count(run_attempts) differs from planned_attempts; canceled is still allowed', async () => {
    const run = await freshRun(t);
    await addAttempt(run);
    const err = await go(run, 'running', undefined, t).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ManifestInvariantError);
    expect((err as ManifestInvariantError).reason).toBe('manifest_count');
    expect((await read(run, t))?.status).toBe('queued');
    expect((await go(run, 'canceled', undefined, t)).status).toBe('canceled');
  });

  it('queued -> running is refused when count(distinct case) x repeats differs from planned_attempts', async () => {
    const run = await freshRun(t, 2, 2);
    await t.owner.query('UPDATE runs SET repeats = 5 WHERE id = $1', [run.id]);
    const err = await go(run, 'running', undefined, t).catch((e: unknown) => e);
    expect((err as ManifestInvariantError).reason).toBe('manifest_shape');
  });

  it('completed re-checks the manifest; failed is still allowed', async () => {
    const a = await freshRun(t);
    await go(a, 'running', undefined, t);
    await addAttempt(a);
    await settleAttempts(a, 'succeeded', t);
    const err = await go(a, 'completed', undefined, t).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ManifestInvariantError);
    expect((err as ManifestInvariantError).reason).toBe('manifest_count');
    expect((await go(a, 'failed', 'manifest broken', t)).status).toBe('failed');
  });
});
