import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  ConflictError,
  ConstraintViolationError,
  NotFoundError,
  ValidationError,
  createDatabase,
} from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { guard } from '../../src/repo/helpers.js';
import { createTestDatabase, newId } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/** Behaviour of the nine repositories (happy paths, boundary validation, error mapping). All as driftguard_app. */
let db: TestDb;
let database: Database;
let orgId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 4 });
  orgId = newId();
  await database.withTenant(orgId, (r) => r.orgs.create({ slug: 'repo-org', name: 'Repo Org' }));
});
afterAll(async () => {
  await database.close();
  await db.drop();
});

describe('orgs and projects', () => {
  it('orgs.get returns the tenant org; creating it twice conflicts', async () => {
    const org = await database.withTenant(orgId, (r) => r.orgs.get());
    expect(org?.id).toBe(orgId);
    expect(org?.slug).toBe('repo-org');
    await expect(
      database.withTenant(orgId, (r) => r.orgs.create({ slug: 'other', name: 'x' })),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('projects: create (default policy), get, getBySlug, list, update, archive', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'p1', name: 'P1' }),
    );
    expect(p.gatePolicy).toEqual({ schema_version: 1, on_inconclusive: 'neutral' });
    expect((await database.withTenant(orgId, (r) => r.projects.get(p.id)))?.slug).toBe('p1');
    expect((await database.withTenant(orgId, (r) => r.projects.getBySlug('p1')))?.id).toBe(p.id);
    const upd = await database.withTenant(orgId, (r) =>
      r.projects.update(p.id, { name: 'P1b', gatePolicy: { on_inconclusive: 'block' } }),
    );
    expect(upd.name).toBe('P1b');
    expect(upd.gatePolicy.on_inconclusive).toBe('block');
    await database.withTenant(orgId, (r) => r.projects.update(p.id, { archivedAt: new Date() }));
    const active = await database.withTenant(orgId, (r) => r.projects.list());
    expect(active.map((x) => x.id)).not.toContain(p.id);
    const all = await database.withTenant(orgId, (r) => r.projects.list({ includeArchived: true }));
    expect(all.map((x) => x.id)).toContain(p.id);
  });

  it('rejects bad input at the boundary with ValidationError, and a duplicate slug with ConflictError', async () => {
    await expect(
      database.withTenant(orgId, (r) => r.projects.create({ slug: 'Bad Slug!', name: 'x' })),
    ).rejects.toBeInstanceOf(ValidationError);
    await expect(
      database.withTenant(orgId, (r) =>
        r.projects.create({
          slug: 'p2',
          name: 'x',
          gatePolicy: { on_inconclusive: 'maybe' as never },
        }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
    await database.withTenant(orgId, (r) => r.projects.create({ slug: 'dup', name: 'x' }));
    await expect(
      database.withTenant(orgId, (r) => r.projects.create({ slug: 'dup', name: 'y' })),
    ).rejects.toBeInstanceOf(ConflictError);
  });

  it('get of an unknown id is null; update of an unknown id is NotFound', async () => {
    expect(await database.withTenant(orgId, (r) => r.projects.get(newId()))).toBeNull();
    await expect(
      database.withTenant(orgId, (r) => r.projects.update(newId(), { name: 'x' })),
    ).rejects.toBeInstanceOf(NotFoundError);
  });
});

describe('datasets, agents, agent versions', () => {
  it('datasets and agents: create, get, list, update; duplicate name conflicts; unknown project is NotFound', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'da', name: 'DA' }),
    );
    const d = await database.withTenant(orgId, (r) =>
      r.datasets.create({ projectId: p.id, name: 'd', description: 'x' }),
    );
    expect(
      (await database.withTenant(orgId, (r) => r.datasets.list(p.id))).map((x) => x.id),
    ).toEqual([d.id]);
    expect(
      (await database.withTenant(orgId, (r) => r.datasets.update(d.id, { description: null })))
        .description,
    ).toBeNull();
    await expect(
      database.withTenant(orgId, (r) => r.datasets.create({ projectId: p.id, name: 'd' })),
    ).rejects.toBeInstanceOf(ConflictError);
    await expect(
      database.withTenant(orgId, (r) => r.datasets.create({ projectId: newId(), name: 'z' })),
    ).rejects.toBeInstanceOf(NotFoundError);
    const a = await database.withTenant(orgId, (r) =>
      r.agents.create({ projectId: p.id, name: 'a' }),
    );
    expect((await database.withTenant(orgId, (r) => r.agents.get(a.id)))?.name).toBe('a');
    expect(
      (await database.withTenant(orgId, (r) => r.agents.update(a.id, { name: 'a2' }))).name,
    ).toBe('a2');
    expect((await database.withTenant(orgId, (r) => r.agents.list(p.id))).map((x) => x.id)).toEqual(
      [a.id],
    );
  });

  it('agentVersions.getOrCreate: same config returns the same version, a new config gets version + 1', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'av', name: 'AV' }),
    );
    const a = await database.withTenant(orgId, (r) =>
      r.agents.create({ projectId: p.id, name: 'a' }),
    );
    const cfg = { prompt: 'p', model: 'm', params: { temperature: 0 } };
    const v1 = await database.withTenant(orgId, (r) =>
      r.agentVersions.getOrCreate({ agentId: a.id, config: cfg }),
    );
    const again = await database.withTenant(orgId, (r) =>
      r.agentVersions.getOrCreate({
        agentId: a.id,
        config: { model: 'm', params: { temperature: 0 }, prompt: 'p' },
      }),
    );
    expect(v1.created).toBe(true);
    expect(again.created).toBe(false);
    expect(again.version.id).toBe(v1.version.id);
    expect(v1.version.version).toBe(1);
    const v2 = await database.withTenant(orgId, (r) =>
      r.agentVersions.getOrCreate({ agentId: a.id, config: { ...cfg, prompt: 'p2' } }),
    );
    expect(v2.version.version).toBe(2);
    expect(
      (await database.withTenant(orgId, (r) => r.agentVersions.list(a.id))).map((x) => x.version),
    ).toEqual([1, 2]);
    await expect(
      database.withTenant(orgId, (r) =>
        r.agentVersions.getOrCreate({ agentId: a.id, config: { prompt: 'p' } as never }),
      ),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});

describe('cases', () => {
  it('createRevision numbers revisions, reuses identical content, tags are a set; listLatest respects retire', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'cs', name: 'CS' }),
    );
    const d = await database.withTenant(orgId, (r) =>
      r.datasets.create({ projectId: p.id, name: 'd' }),
    );
    const mk = (patch: object = {}) =>
      database.withTenant(orgId, (r) =>
        r.cases.createRevision({
          datasetId: d.id,
          key: 'k',
          input: { q: 1 },
          tags: ['b', 'a'],
          ...patch,
        }),
      );
    const v1 = await mk();
    expect(v1.case.revision).toBe(1);
    expect(v1.case.tags).toEqual(['a', 'b']);
    expect(v1.case.gateMode).toBe('statistical');
    const same = await mk({ tags: ['a', 'b', 'a'] });
    expect(same.created).toBe(false);
    const v2 = await mk({ input: { q: 2 } });
    expect(v2.case.revision).toBe(2);
    expect(v2.case.contentHash).not.toBe(v1.case.contentHash);
    const latest = await database.withTenant(orgId, (r) => r.cases.listLatest(d.id));
    expect(latest.map((c) => c.id)).toEqual([v2.case.id]);
    await database.withTenant(orgId, (r) => r.cases.retire(v2.case.id));
    expect(await database.withTenant(orgId, (r) => r.cases.listLatest(d.id))).toEqual([]);
    // the old revision row is untouched
    expect((await database.withTenant(orgId, (r) => r.cases.get(v1.case.id)))?.input).toEqual({
      q: 1,
    });
  });

  it('validates untrusted jsonb: depth, size and shape', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'cv', name: 'CV' }),
    );
    const d = await database.withTenant(orgId, (r) =>
      r.datasets.create({ projectId: p.id, name: 'd' }),
    );
    let deep: unknown = 1;
    for (let i = 0; i < 100; i++) deep = [deep];
    const attempt = (patch: object) =>
      database.withTenant(orgId, (r) =>
        r.cases.createRevision({ datasetId: d.id, key: 'k', input: { q: 1 }, ...patch }),
      );
    await expect(attempt({ input: deep })).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt({ input: { s: 'x'.repeat(1_048_576) } })).rejects.toBeInstanceOf(
      ValidationError,
    );
    await expect(attempt({ gateMode: 'soft' })).rejects.toBeInstanceOf(ValidationError);
    await expect(attempt({ checks: [{ name: '' }] })).rejects.toBeInstanceOf(ValidationError);
  });

  it('maps a real Postgres CHECK violation (23514) to ConstraintViolationError, naming the constraint', async () => {
    // The boundary now refuses everything the jsonb size CHECKs would refuse (jsonbTextBytes), so those CHECKs
    // are unreachable through a repository by design. The mapping is exercised with a genuine server error.
    const owner = new pg.Pool({ connectionString: db.ownerUrl, max: 1 });
    try {
      const error = await guard(() =>
        owner.query(
          `CREATE TEMP TABLE guard_probe (x int CONSTRAINT guard_probe_positive CHECK (x > 0));
           INSERT INTO guard_probe VALUES (0)`,
        ),
      ).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(ConstraintViolationError);
      expect((error as ConstraintViolationError).constraint).toBe('guard_probe_positive');
    } finally {
      await owner.end();
    }
  });

  it('a value the old 1 MiB text limit refused (1 MiB of compact JSON, worst structural case) is now stored and read back', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'cc', name: 'CC' }),
    );
    const d = await database.withTenant(orgId, (r) =>
      r.datasets.create({ projectId: p.id, name: 'd' }),
    );
    // [0,0,...] is 2 compact bytes and 3 jsonb text bytes per element: 524,287 elements = 1,048,575 compact
    // bytes (accepted by the boundary) and 1,572,861 text bytes (over the old CHECK, under the new one).
    const input = Array<number>(524_287).fill(0);
    const { case: stored } = await database.withTenant(orgId, (r) =>
      r.cases.createRevision({ datasetId: d.id, key: 'k', input }),
    );
    expect(stored.input).toEqual(input);
  });
});

describe('runs.list (Q1 keyset) and results', () => {
  it('pages newest first without gaps or duplicates', async () => {
    const p = await database.withTenant(orgId, (r) =>
      r.projects.create({ slug: 'rl', name: 'RL' }),
    );
    const d = await database.withTenant(orgId, (r) =>
      r.datasets.create({ projectId: p.id, name: 'd' }),
    );
    await database.withTenant(orgId, (r) =>
      r.cases.createRevision({ datasetId: d.id, key: 'k', input: { q: 1 } }),
    );
    const a = await database.withTenant(orgId, (r) =>
      r.agents.create({ projectId: p.id, name: 'a' }),
    );
    const v = await database.withTenant(orgId, (r) =>
      r.agentVersions.getOrCreate({ agentId: a.id, config: { prompt: 'p', model: 'm' } }),
    );
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const { run } = await database.withTenant(orgId, (r) =>
        r.runs.createRun({
          projectId: p.id,
          datasetId: d.id,
          agentVersionId: v.version.id,
          mode: 'live',
          repeats: 1,
          trigger: 'manual',
          engineVersion: 'e',
        }),
      );
      ids.push(run.id);
    }
    const seen: string[] = [];
    let cursor: string | undefined;
    do {
      const page = await database.withTenant(orgId, (r) =>
        r.runs.list(p.id, { limit: 2, ...(cursor === undefined ? {} : { cursor }) }),
      );
      expect(page.items.length).toBeLessThanOrEqual(2);
      seen.push(...page.items.map((x) => x.id));
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
    expect(seen).toEqual([...ids].reverse());
    await expect(
      database.withTenant(orgId, (r) => r.runs.list(p.id, { cursor: 'garbage' })),
    ).rejects.toBeInstanceOf(ValidationError);
  });

  it('results.insert enforces the status/score coupling and one result per (attempt, check)', async () => {
    const [run] = await database.withTenant(orgId, async (r) => {
      const projects = await r.projects.getBySlug('rl');
      return (await r.runs.list(projects?.id ?? '', { limit: 1 })).items;
    });
    const attempt = (
      await database.withTenant(orgId, (r) => r.runAttempts.listByRun(run?.id ?? ''))
    )[0];
    const ins = (patch: object) =>
      database.withTenant(orgId, (r) =>
        r.results.insert({
          attemptId: attempt?.id ?? '',
          checkName: 'c',
          status: 'ok',
          score: 0.5,
          ...patch,
        } as never),
      );
    await expect(ins({ score: null })).rejects.toBeInstanceOf(ValidationError);
    await expect(ins({ status: 'error', score: 0.5 })).rejects.toBeInstanceOf(ValidationError);
    await expect(ins({ score: 1.5 })).rejects.toBeInstanceOf(ValidationError);
    const ok = await ins({});
    expect(ok.score).toBe(0.5);
    await expect(ins({})).rejects.toBeInstanceOf(ConflictError);
    const err = await ins({
      checkName: 'e',
      status: 'error',
      score: null,
      details: { why: 'timeout' },
    });
    expect(err.status).toBe('error');
    expect(
      (await database.withTenant(orgId, (r) => r.results.listByAttempt(attempt?.id ?? '')))
        .map((x) => x.checkName)
        .sort(),
    ).toEqual(['c', 'e']);
  });
});
