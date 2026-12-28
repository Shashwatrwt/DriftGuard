import { AUDIT_DETAILS } from '@driftguard/core';
import type { AuditAction } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { ConflictError, NotFoundError, ValidationError, createDatabase } from '../../src/index.js';
import type { Database, MemberRepos } from '../../src/index.js';
import {
  createTestDatabase,
  newId,
  pgError,
  seedMember,
  seedUser,
  snapshotAll,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * M2c-1, I4 (spec §4.2, §7) and N24 part 2: the org-scoped writes of the `withMember` door write their audit row in the
 * SAME transaction, with the verified actor. Door contrast: the `withTenant` repositories (workers, M1 fixtures) write
 * none. A generated meta-test classifies EVERY method of EVERY repository of the door: read-only, audited (with its
 * action and a probe that must produce exactly one event of that action), or pending with a reason; a new method that
 * is none of these fails the test.
 */
let db: TestDb;
let database: Database;
let owner: pg.Pool;
let userId: string;
let orgId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 4 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  userId = await seedUser(auth, 'maker');
  await auth.end();
  orgId = (await database.createOrgWithOwner(userId, { slug: 'audited-org', name: 'Audited org' }))
    .orgId;
});
afterAll(async () => {
  await database.close();
  await owner.end();
  await db.drop();
});

interface EventRow {
  action: string;
  actor: string;
  target_type: string;
  target_id: string;
  request_id: string | null;
  details: unknown;
}
const events = async (action: string): Promise<EventRow[]> =>
  (
    await owner.query<EventRow>(
      'SELECT action, actor, target_type, target_id, request_id, details FROM audit_events WHERE org_id = $1 AND action = $2 ORDER BY id',
      [orgId, action],
    )
  ).rows;
const countAll = async (): Promise<number> =>
  Number((await owner.query<{ n: string }>('SELECT count(*) AS n FROM audit_events')).rows[0]?.n);
const door = <T>(
  action: Parameters<Database['withMember']>[0]['action'],
  fn: (repos: MemberRepos) => Promise<T>,
): Promise<T> => database.withMember({ userId, orgId, action }, (repos) => fn(repos));

describe('org.updated', () => {
  it('orgs.update renames the org and writes one org.updated row with field names only', async () => {
    const before = (await events('org.updated')).length;
    const org = await door('org:update', (r) => r.orgs.update({ name: 'Renamed org' }));
    expect(org).toMatchObject({ id: orgId, slug: 'audited-org', name: 'Renamed org' });
    const rows = await events('org.updated');
    expect(rows.length - before).toBe(1);
    const last = rows[rows.length - 1];
    expect(last).toMatchObject({
      actor: `user:${userId}`,
      target_type: 'org',
      target_id: orgId,
      request_id: null,
    });
    expect(AUDIT_DETAILS['org.updated'].parse(last?.details)).toEqual({ fields: ['name'] });
    expect(JSON.stringify(last?.details)).not.toContain('Renamed');
    const stored = await owner.query('SELECT name FROM orgs WHERE id = $1', [orgId]);
    expect(stored.rows).toEqual([{ name: 'Renamed org' }]);
  });

  it('refuses a patch with any other key (the slug is immutable) and writes nothing', async () => {
    const before = await snapshotAll(owner, ['orgs', 'audit_events']);
    await expect(
      door('org:update', (r) =>
        r.orgs.update({ name: 'x', slug: 'hijack' } as unknown as { name: string }),
      ),
    ).rejects.toThrow(/invalid input/);
    expect(await snapshotAll(owner, ['orgs', 'audit_events'])).toEqual(before);
  });
});

describe('project.created and project.updated', () => {
  let projectId: string;

  it('projects.create writes the project and one project.created row (slug only)', async () => {
    const project = await door('project:create', (r) =>
      r.projects.create({ slug: 'alpha', name: 'Alpha' }),
    );
    projectId = project.id;
    const rows = await events('project.created');
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor: `user:${userId}`,
      target_type: 'project',
      target_id: projectId,
      request_id: null,
    });
    expect(AUDIT_DETAILS['project.created'].parse(rows[0]?.details)).toEqual({ slug: 'alpha' });
    expect(JSON.stringify(rows[0]?.details)).not.toContain('Alpha');
  });

  it('projects.update derives the field list from the patch, with the archive direction', async () => {
    await door('project:update', (r) =>
      r.projects.update(projectId, { name: 'Alpha 2', gatePolicy: { on_inconclusive: 'block' } }),
    );
    await door('project:update', (r) => r.projects.update(projectId, { archivedAt: new Date() }));
    await door('project:update', (r) => r.projects.update(projectId, { archivedAt: null }));
    const details = (await events('project.updated')).map((e) =>
      AUDIT_DETAILS['project.updated'].parse(e.details),
    );
    expect(details).toEqual([
      { fields: ['name', 'gatePolicy'] },
      { fields: ['archived'], archived: true },
      { fields: ['archived'], archived: false },
    ]);
    for (const e of await events('project.updated')) {
      expect(e).toMatchObject({
        actor: `user:${userId}`,
        target_type: 'project',
        target_id: projectId,
      });
    }
  });

  it('failed writes leave no audit row: duplicate slug, unknown project id, empty patch', async () => {
    const before = await countAll();
    const dup = await door('project:create', (r) =>
      r.projects.create({ slug: 'alpha', name: 'Again' }).catch((e: unknown) => e),
    );
    expect(dup).toBeInstanceOf(ConflictError);
    expect((dup as ConflictError).constraint).toBe('projects_org_slug_unique');
    const unknown = await door('project:update', (r) =>
      r.projects.update(newId(), { name: 'x' }).catch((e: unknown) => e),
    );
    expect(unknown).toBeInstanceOf(NotFoundError);
    const empty = await door('project:update', (r) =>
      r.projects.update(projectId, {}).catch((e: unknown) => e),
    );
    expect(empty).toBeInstanceOf(ValidationError);
    expect(await countAll()).toBe(before);
  });
});

describe('door contrast: withTenant repositories write no audit row', () => {
  it('projects.create/update through withTenant add no audit_events row', async () => {
    const before = await countAll();
    await database.withTenant(orgId, async (r) => {
      const p = await r.projects.create({ slug: 'worker-made', name: 'Worker made' });
      await r.projects.update(p.id, { name: 'Worker renamed' });
    });
    expect(await countAll()).toBe(before);
  });

  it('the withTenant org repository has no update method (it would be an unaudited rename)', async () => {
    const keys = await database.withTenant(orgId, (r) => Promise.resolve(Object.keys(r.orgs)));
    expect(keys.sort()).toEqual(['create', 'get']);
  });
});

describe('N24 part 2: a fault after the audit insert rolls back BOTH the change and the event', () => {
  let fault: TestDb;
  let faultDb: Database;
  let faultOwner: pg.Pool;
  let faultUser: string;
  let faultOrg: string;
  let faultProject: string;

  beforeAll(async () => {
    fault = await createTestDatabase();
    faultDb = createDatabase(fault.appUrl, { maxConnections: 2 });
    faultOwner = new pg.Pool({ connectionString: fault.ownerUrl, max: 2 });
    const auth = new pg.Pool({ connectionString: fault.authUrl, max: 1 });
    faultUser = await seedUser(auth, 'fault');
    await auth.end();
    faultOrg = (
      await faultDb.createOrgWithOwner(faultUser, { slug: 'fault-org', name: 'Fault org' })
    ).orgId;
    faultProject = await faultDb.withTenant(
      faultOrg,
      async (r) => (await r.projects.create({ slug: 'p', name: 'P' })).id,
    );
    await faultOwner.query(`
      CREATE FUNCTION inject_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected fault after audit insert' USING ERRCODE = 'P0001'; END $$`);
  });
  afterAll(async () => {
    await faultDb.close();
    await faultOwner.end();
    await fault.drop();
  });

  const tables = ['orgs', 'projects', 'audit_events'];
  const cases: {
    action: AuditAction;
    run: () => Promise<unknown>;
  }[] = [
    {
      action: 'org.updated',
      run: () =>
        faultDb.withMember({ userId: faultUser, orgId: faultOrg, action: 'org:update' }, (r) =>
          r.orgs.update({ name: 'Never stored' }),
        ),
    },
    {
      action: 'project.created',
      run: () =>
        faultDb.withMember({ userId: faultUser, orgId: faultOrg, action: 'project:create' }, (r) =>
          r.projects.create({ slug: 'never', name: 'Never stored' }),
        ),
    },
    {
      action: 'project.updated',
      run: () =>
        faultDb.withMember({ userId: faultUser, orgId: faultOrg, action: 'project:update' }, (r) =>
          r.projects.update(faultProject, { name: 'Never stored' }),
        ),
    },
  ];

  it.each(cases)(
    '$action: immediate fault, then fault deferred to COMMIT',
    async ({ action, run }) => {
      // Control: the same call succeeds without the fault, so the failures below are caused by it.
      const control = await pgError(run);
      expect(control).toBeNull();
      for (const deferred of [false, true]) {
        await faultOwner.query(
          deferred
            ? `CREATE CONSTRAINT TRIGGER inject AFTER INSERT ON audit_events DEFERRABLE INITIALLY DEFERRED
             FOR EACH ROW WHEN (NEW.action = '${action}') EXECUTE FUNCTION inject_fault()`
            : `CREATE TRIGGER inject AFTER INSERT ON audit_events FOR EACH ROW
             WHEN (NEW.action = '${action}') EXECUTE FUNCTION inject_fault()`,
        );
        try {
          // A fresh slug per attempt for create (the control already used `never`).
          const before = await snapshotAll(faultOwner, tables);
          const error = await pgError(() =>
            action === 'project.created'
              ? faultDb.withMember(
                  { userId: faultUser, orgId: faultOrg, action: 'project:create' },
                  (r) => r.projects.create({ slug: `never-${String(deferred)}`, name: 'Never' }),
                )
              : run(),
          );
          expect(error?.message, `${action} deferred=${String(deferred)}`).toMatch(
            /injected fault/,
          );
          expect(await snapshotAll(faultOwner, tables)).toEqual(before);
        } finally {
          await faultOwner.query('DROP TRIGGER inject ON audit_events');
        }
      }
    },
  );
});

/**
 * GENERATED META-TEST (owner addition): every method of every repository the `withMember` door hands out is classified.
 * Read-only methods are listed by name; every other method is either AUDITED (action + a probe that must add exactly one
 * event of that action and no other) or PENDING with the reason it is not audited yet. An unclassified method, or a
 * classified method that no longer exists, fails.
 */
const READ_ONLY = new Set([
  'members.list',
  'orgs.get',
  'projects.get',
  'projects.getBySlug',
  'projects.list',
  'datasets.get',
  'datasets.list',
  'cases.get',
  'cases.listLatest',
  'agents.get',
  'agents.list',
  'agentVersions.get',
  'agentVersions.list',
  'runs.get',
  'runs.list',
  'runs.findReusableBaseline',
  'runs.listForPr',
  'runs.checkCompatibility',
  'runAttempts.listByRun',
  'runAttempts.progress',
  'runAttempts.listErrored',
  'runAttempts.historyForCase',
  'results.listByAttempt',
  'scores.perCase',
  'scores.paired',
  'scores.hardGateFindings',
]);

/** Fresh disposable members for the member probes (owner-role seeding; the probes run as the org's owner). */
const memberProbe = async (
  role: 'member' | 'admin',
  fn: (r: MemberRepos, target: string) => Promise<unknown>,
  r: MemberRepos,
): Promise<unknown> => {
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  const target = await seedUser(auth, 'probe');
  await auth.end();
  await seedMember(owner, orgId, target, role);
  return fn(r, target);
};

/** `run` replaces the door call for a method that needs another caller (leave: the caller is the one who leaves). */
const AUDITED: Record<
  string,
  { action: AuditAction; probe: (r: MemberRepos) => Promise<unknown>; run?: () => Promise<unknown> }
> = {
  'members.leave': {
    action: 'member.left',
    probe: () => Promise.resolve(),
    run: async () => {
      const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
      const leaver = await seedUser(auth, 'leaver');
      await auth.end();
      await seedMember(owner, orgId, leaver, 'viewer');
      await database.withMember({ userId: leaver, orgId, action: 'member:leave' }, (r) =>
        r.members.leave(),
      );
    },
  },
  'members.changeRole': {
    action: 'member.role_changed',
    probe: (r) =>
      memberProbe(
        'member',
        (repos, target) =>
          repos.members.changeRole({
            userId: target,
            role: 'viewer',
            sessionCreatedAt: new Date(),
          }),
        r,
      ),
  },
  'members.remove': {
    action: 'member.removed',
    probe: (r) =>
      memberProbe(
        'member',
        (repos, target) => repos.members.remove({ userId: target, sessionCreatedAt: new Date() }),
        r,
      ),
  },
  'orgs.update': { action: 'org.updated', probe: (r) => r.orgs.update({ name: 'Meta probe' }) },
  'projects.create': {
    action: 'project.created',
    probe: (r) => r.projects.create({ slug: `meta-${newId().slice(-8)}`, name: 'Meta' }),
  },
  'projects.update': {
    action: 'project.updated',
    probe: async (r) => {
      const [first] = await r.projects.list({ includeArchived: true });
      if (first === undefined) throw new Error('no project to update');
      return r.projects.update(first.id, { name: 'Meta renamed' });
    },
  },
};

const PENDING: Record<string, string> = {
  'orgs.create':
    'M1 org bootstrap; on this door it can only fail 23505 (the org row exists). Removed from MemberRepos in M2c-2 or M3.',
  'datasets.create': 'no API route yet; audited with the dataset routes in M3',
  'datasets.update': 'no API route yet; M3',
  'cases.createRevision': 'no API route yet; M3',
  'cases.retire': 'no API route yet; M3',
  'agents.create': 'no API route yet; M3',
  'agents.update': 'no API route yet; M3',
  'agentVersions.getOrCreate': 'no API route yet; M3',
  'runs.createRun': 'no API route yet; M3',
  'runs.transition': 'no API route yet; M3',
  'results.insert': 'worker path (withTenant), not an org-member write',
};

describe('generated: every write method of the withMember door is audited or explicitly pending', () => {
  let methods: string[];
  beforeAll(async () => {
    methods = await door('org:read', (r) =>
      Promise.resolve(
        Object.entries(r).flatMap(([repo, impl]) =>
          Object.keys(impl as object).map((m) => `${repo}.${m}`),
        ),
      ),
    );
  });

  it('classification is complete and has no stale entry', () => {
    const classified = [...READ_ONLY, ...Object.keys(AUDITED), ...Object.keys(PENDING)].sort();
    expect(methods.sort()).toEqual(classified);
    for (const name of Object.keys(PENDING)) {
      expect(PENDING[name]?.length, name).toBeGreaterThan(10);
      expect(Object.hasOwn(AUDITED, name) || READ_ONLY.has(name), name).toBe(false);
    }
  });

  it('every audited method maps to an action that exists, and the registry is not vacuous', () => {
    expect(Object.keys(AUDITED).length).toBeGreaterThanOrEqual(6);
    for (const { action } of Object.values(AUDITED)) {
      expect(Object.hasOwn(AUDIT_DETAILS, action), action).toBe(true);
    }
  });

  it.each(Object.entries(AUDITED))(
    '%s adds exactly one event, of its own action',
    async (_name, entry) => {
      const counts = async () =>
        Object.fromEntries(
          (
            await owner.query<{ action: string; n: number }>(
              'SELECT action, count(*)::int AS n FROM audit_events GROUP BY action',
            )
          ).rows.map((r) => [r.action, r.n]),
        ) as Record<string, number>;
      const before = await counts();
      if (entry.run === undefined) await door('project:update', entry.probe);
      else await entry.run();
      const after = await counts();
      const delta = Object.fromEntries(
        [...new Set([...Object.keys(before), ...Object.keys(after)])]
          .map((a) => [a, (after[a] ?? 0) - (before[a] ?? 0)] as const)
          .filter(([, n]) => n !== 0),
      );
      expect(delta).toEqual({ [entry.action]: 1 });
    },
  );

  it('the pending write methods add no audit row today (they are not audited, and this says so)', async () => {
    const before = await countAll();
    await door('org:read', async (r) => {
      // orgs.create fails 23505 on this door; nothing else is exercised here (no fixtures for the M3 methods).
      await r.orgs.create({ slug: 'dup', name: 'Dup' }).catch(() => undefined);
    }).catch(() => undefined);
    expect(await countAll()).toBe(before);
  });
});
