import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openWorld, waitForLockWaiters } from '../harness/index.js';
import type { World } from '../harness/index.js';

/**
 * Spec §8.3 "Versioning": same config_hash returns the existing agent version; a new case revision never
 * alters the old row; Q6 returns the latest revision and respects retired_at.
 */
let w: World;
let S: World['seed'];
beforeAll(async () => {
  w = await openWorld('ver', { cases: 1, repeats: 1 });
  S = w.seed;
});
afterAll(async () => {
  await w.close();
});

describe('agent versions', () => {
  it('the same config (by hash, whatever the key order) returns the existing version; a new config is the next version', async () => {
    const agent = await w.database.withTenant(S.orgId, (r) =>
      r.agents.create({ projectId: S.projectId, name: 'versioned' }),
    );
    const get = (config: { prompt: string; model: string; params?: Record<string, number> }) =>
      w.database.withTenant(S.orgId, (r) =>
        r.agentVersions.getOrCreate({ agentId: agent.id, config }),
      );
    const v1 = await get({ prompt: 'p', model: 'm', params: { a: 1, b: 2 } });
    expect([v1.created, v1.version.version]).toEqual([true, 1]);
    const again = await get({ params: { b: 2, a: 1 }, model: 'm', prompt: 'p' });
    expect([again.created, again.version.id]).toEqual([false, v1.version.id]);
    const v2 = await get({ prompt: 'p2', model: 'm' });
    expect([v2.created, v2.version.version]).toEqual([true, 2]);
    const back = await get({ prompt: 'p', model: 'm', params: { a: 1, b: 2 } });
    expect(back.version.id).toBe(v1.version.id); // an older config is found again, not re-versioned

    const all = await w.database.withTenant(S.orgId, (r) => r.agentVersions.list(agent.id));
    expect(all.map((v) => v.version)).toEqual([1, 2]);
  });

  it('versions are per agent: the same config under another agent is version 1 of that agent', async () => {
    const other = await w.database.withTenant(S.orgId, (r) =>
      r.agents.create({ projectId: S.projectId, name: 'versioned-2' }),
    );
    const v = await w.database.withTenant(S.orgId, (r) =>
      r.agentVersions.getOrCreate({ agentId: other.id, config: { prompt: 'p', model: 'm' } }),
    );
    expect([v.created, v.version.version]).toEqual([true, 1]);
  });

  it('concurrent callers with the same new config all get one version', async () => {
    const agent = await w.database.withTenant(S.orgId, (r) =>
      r.agents.create({ projectId: S.projectId, name: 'concurrent' }),
    );
    const calls = Array.from({ length: 4 }, () =>
      w.database.withTenant(S.orgId, (r) =>
        r.agentVersions.getOrCreate({ agentId: agent.id, config: { prompt: 'same', model: 'm' } }),
      ),
    );
    const results = await Promise.all(calls);
    expect(new Set(results.map((x) => x.version.id)).size).toBe(1);
    expect(results.filter((x) => x.created)).toHaveLength(1);
    expect(
      (await w.database.withTenant(S.orgId, (r) => r.agentVersions.list(agent.id))).map(
        (v) => v.version,
      ),
    ).toEqual([1]);
  });

  it('the loser of a same-config race (the winner has not committed yet) gets the winner row and created: false', async () => {
    const agent = await w.database.withTenant(S.orgId, (r) =>
      r.agents.create({ projectId: S.projectId, name: 'deterministic-race' }),
    );
    const config = { prompt: 'race', model: 'm' };
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    let winnerRow: { id: string } | undefined;
    let markInserted: () => void = () => undefined;
    const inserted = new Promise<void>((resolve) => {
      markInserted = resolve;
    });
    const holder = w.database.withTenant(S.orgId, async (r) => {
      winnerRow = (await r.agentVersions.getOrCreate({ agentId: agent.id, config })).version;
      markInserted();
      await held; // keep the transaction open: the row is invisible to everybody else
    });
    await Promise.race([inserted, holder]); // a holder that fails early rejects here instead of hanging
    // the loser cannot see the uncommitted row, so it passes the early lookup and blocks on the unique index
    const loser = w.database.withTenant(S.orgId, (r) =>
      r.agentVersions.getOrCreate({ agentId: agent.id, config }),
    );
    try {
      await waitForLockWaiters(
        w.app,
        1,
        'the second getOrCreate should block on the first one (uncommitted unique index entry)',
      );
    } catch (error) {
      release(); // never leave the first transaction open: it would hang the teardown
      throw error;
    }
    release();
    const result = await loser;
    await holder;
    expect(result.created).toBe(false);
    expect(result.version.id).toBe(winnerRow?.id);
    expect(
      (await w.database.withTenant(S.orgId, (r) => r.agentVersions.list(agent.id))).map(
        (v) => v.version,
      ),
    ).toEqual([1]);
  });
});

describe('case revisions and Q6', () => {
  const mkDs = (name: string) =>
    w.database.withTenant(
      S.orgId,
      async (r) => (await r.datasets.create({ projectId: S.projectId, name })).id,
    );
  const rev = (datasetId: string, key: string, q: number) =>
    w.database.withTenant(S.orgId, (r) => r.cases.createRevision({ datasetId, key, input: { q } }));

  it('a new revision never alters the old row (every column, including retired_at)', async () => {
    const ds = await mkDs('ver-immutable');
    const r1 = await rev(ds, 'k', 1);
    const before = await w.database.withTenant(S.orgId, (r) => r.cases.get(r1.case.id));
    const r2 = await rev(ds, 'k', 2);
    expect([r1.case.revision, r2.case.revision]).toEqual([1, 2]);
    expect(r2.case.id).not.toBe(r1.case.id);
    expect(await w.database.withTenant(S.orgId, (r) => r.cases.get(r1.case.id))).toEqual(before);
    expect(before?.input).toEqual({ q: 1 });
    expect(before?.retiredAt).toBeNull();
  });

  it('Q6 returns the latest revision of each key, ordered by key', async () => {
    const ds = await mkDs('ver-q6');
    for (const q of [1, 2, 3]) await rev(ds, 'a', q);
    await rev(ds, 'b', 1);
    for (const q of [1, 2]) await rev(ds, 'c', q);
    const latest = await w.database.withTenant(S.orgId, (r) => r.cases.listLatest(ds));
    expect(latest.map((c) => [c.key, c.revision, c.input])).toEqual([
      ['a', 3, { q: 3 }],
      ['b', 1, { q: 1 }],
      ['c', 2, { q: 2 }],
    ]);
  });

  it('Q6 respects retired_at: a retired latest revision removes the key; it does not fall back to an older revision', async () => {
    const ds = await mkDs('ver-retire');
    await rev(ds, 'a', 1);
    const a2 = await rev(ds, 'a', 2);
    await rev(ds, 'b', 1);
    const retired = await w.database.withTenant(S.orgId, (r) => r.cases.retire(a2.case.id));
    expect(retired.retiredAt).toBeInstanceOf(Date);
    expect(
      (await w.database.withTenant(S.orgId, (r) => r.cases.listLatest(ds))).map((c) => c.key),
    ).toEqual(['b']);
    // retiring twice is idempotent and keeps the first timestamp
    const twice = await w.database.withTenant(S.orgId, (r) => r.cases.retire(a2.case.id));
    expect(twice.retiredAt?.getTime()).toBe(retired.retiredAt?.getTime());
  });

  it('re-creating the content of a retired latest revision makes a NEW revision that re-activates the key', async () => {
    const ds = await mkDs('ver-reactivate');
    const a1 = await rev(ds, 'a', 1);
    await w.database.withTenant(S.orgId, (r) => r.cases.retire(a1.case.id));
    expect(await w.database.withTenant(S.orgId, (r) => r.cases.listLatest(ds))).toEqual([]);
    const again = await rev(ds, 'a', 1);
    expect([again.created, again.case.revision]).toEqual([true, 2]);
    expect(
      (await w.database.withTenant(S.orgId, (r) => r.cases.listLatest(ds))).map((c) => c.id),
    ).toEqual([again.case.id]);
    const old = await w.database.withTenant(S.orgId, (r) => r.cases.get(a1.case.id));
    expect(old?.retiredAt).toBeInstanceOf(Date); // the old row stays retired
  });

  it('identical content creates no new revision', async () => {
    const ds = await mkDs('ver-same');
    const a = await rev(ds, 'a', 1);
    const b = await rev(ds, 'a', 1);
    expect([b.created, b.case.id]).toEqual([false, a.case.id]);
  });
});
