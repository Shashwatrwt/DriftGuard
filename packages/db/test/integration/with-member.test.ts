import type { OrgAction } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, expectTypeOf, it, vi } from 'vitest';

import { createDatabase } from '../../src/database.js';
import type { Database } from '../../src/database.js';
import { ForbiddenError, NotFoundError } from '../../src/errors.js';
import { buildRepos } from '../../src/repo/build-repos.js';
import type { MemberContext, MemberRepos, TenantRepos } from '../../src/repo/types.js';
import { withMember } from '../../src/tenant/with-member.js';
import { withTenant } from '../../src/tenant/with-tenant.js';
import {
  ALL_TABLES,
  createTestDatabase,
  freshId,
  recordingPool,
  seedMember,
  seedOrg,
  seedUser,
  snapshotAll,
} from '../harness/index.js';
import type { SeedIds, TestDb } from '../harness/index.js';

// Spy on buildRepos without changing it: "no repositories exist before the membership is verified" (I3, sabotage S7).
vi.mock('../../src/repo/build-repos.js', async (importOriginal) => {
  const original = await importOriginal<typeof import('../../src/repo/build-repos.js')>();
  return { ...original, buildRepos: vi.fn(original.buildRepos) };
});

/**
 * M2b-2a: `withMember` (M2 spec §4.1 step 4, invariants I1 and I3, T1, T4, N07 DB level, N25). The authorisation
 * expectations below are a literal table, never `can()`. Seeding of members and removals uses the OWNER role (named
 * harness exception: the app role cannot add a second member or change a role).
 */
const ALL_ROLES = ['owner', 'admin', 'member', 'viewer'] as const;
type Role = (typeof ALL_ROLES)[number];

/** Hand-written: which roles may perform each action probed here (a subset of spec §4.3 is enough for the gate). */
const MAY: Readonly<Record<string, readonly Role[]>> = {
  'org:read': ['owner', 'admin', 'member', 'viewer'],
  'project:read': ['owner', 'admin', 'member', 'viewer'],
  'org:update': ['owner', 'admin'],
  'project:create': ['owner', 'admin'],
  'project:update': ['owner', 'admin'],
  'dataset:write': ['owner', 'admin', 'member'],
  'run:create': ['owner', 'admin', 'member'],
  'token:create': ['owner', 'admin'],
  'member:remove': ['owner', 'admin'],
};

let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let auth: pg.Pool;
let api: Database;
let orgA: SeedIds;
let orgB: SeedIds;
const users = {} as Record<Role, string>;
let outsider: string; // member of org B only

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 4 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  api = createDatabase(db.appUrl, { maxConnections: 4 });
  orgA = await seedOrg(app, 'wm-a');
  orgB = await seedOrg(app, 'wm-b');
  for (const role of ALL_ROLES) {
    users[role] = await seedUser(auth, `a-${role}`);
    await seedMember(owner, orgA.orgId, users[role], role);
  }
  outsider = await seedUser(auth, 'b-owner');
  await seedMember(owner, orgB.orgId, outsider, 'owner');
});
afterAll(async () => {
  await api.close();
  await Promise.all([app.end(), owner.end(), auth.end()]);
  await db.drop();
});

const reached = (): { fn: ReturnType<typeof vi.fn<() => Promise<string>>> } => ({
  fn: vi.fn<() => Promise<string>>(() => Promise.resolve('ran')),
});

describe('positive control: a legitimate member gets in', () => {
  it('runs fn with repositories bound to the path org and the role read from the database', async () => {
    const seen = await api.withMember(
      { userId: users.admin, orgId: orgA.orgId, action: 'org:read' },
      async (repos, member) => ({ org: await repos.orgs.get(), member }),
    );
    expect(seen.org?.id).toBe(orgA.orgId);
    expect(seen.member).toEqual({
      role: 'admin',
      actor: `user:${users.admin}`,
      userId: users.admin,
    });
  });
});

describe('I3: the tenant is the one of a verified membership (T1)', () => {
  it('a member of org A entering org B: NotFoundError, fn never runs, no repositories are even built', async () => {
    const probe = reached();
    vi.mocked(buildRepos).mockClear();
    await expect(
      api.withMember({ userId: users.owner, orgId: orgB.orgId, action: 'org:read' }, probe.fn),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(probe.fn).not.toHaveBeenCalled();
    expect(buildRepos).not.toHaveBeenCalled();
  });

  it('a non-member of an existing org and anyone in an unknown org get the same error (T10)', async () => {
    const nonMember = await api
      .withMember({ userId: users.owner, orgId: orgB.orgId, action: 'org:read' }, () =>
        Promise.resolve(1),
      )
      .catch((e: unknown) => e);
    const unknownOrg = await api
      .withMember({ userId: users.owner, orgId: freshId(), action: 'org:read' }, () =>
        Promise.resolve(1),
      )
      .catch((e: unknown) => e);
    expect(nonMember).toBeInstanceOf(NotFoundError);
    expect(unknownOrg).toBeInstanceOf(NotFoundError);
    expect((nonMember as NotFoundError).message).toBe((unknownOrg as NotFoundError).message);
    expect((nonMember as NotFoundError).code).toBe((unknownOrg as NotFoundError).code);
  });

  it('a malformed org id is NotFoundError, not a TypeError', async () => {
    for (const orgId of ['', 'not-a-uuid', "' OR 1=1 --", '../x', orgA.orgId + 'x']) {
      await expect(
        api.withMember({ userId: users.owner, orgId, action: 'org:read' }, () =>
          Promise.resolve(1),
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
    }
  });

  it('P-A1: a valid user id with no auth_users row is simply "no membership"', async () => {
    await expect(
      api.withMember({ userId: freshId(), orgId: orgA.orgId, action: 'org:read' }, () =>
        Promise.resolve(1),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('a removed member (removed_at set) cannot enter', async () => {
    const gone = await seedUser(auth, 'gone');
    await seedMember(owner, orgA.orgId, gone, 'owner', true);
    await expect(
      api.withMember({ userId: gone, orgId: orgA.orgId, action: 'org:read' }, () =>
        Promise.resolve(1),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
  });

  it('repositories are bound to the verified org: the other org is not reachable from inside', async () => {
    const own = await api.withMember(
      { userId: users.owner, orgId: orgA.orgId, action: 'project:read' },
      async (repos) => ({
        mine: await repos.projects.get(orgA.projectId),
        theirs: await repos.projects.get(orgB.projectId),
      }),
    );
    expect(own.mine?.id).toBe(orgA.projectId);
    expect(own.theirs).toBeNull();
  });
});

/**
 * P-A2: before the membership is verified, no tenant data is read. Shown three ways: the owner role (sees every row)
 * proves org B really holds data, so "nothing came back" is not vacuous; a recorder on the pool lists every statement
 * the call sends, and the only one that touches a table is the `memberships` read; and the rejected call returns
 * NotFoundError, not a database error, although `app.org_id` was set to B.
 */
describe('P-A2: nothing but the membership row is read before the caller is verified', () => {
  const TENANT_TABLES_OTHER_THAN_MEMBERSHIPS = [
    'orgs',
    'projects',
    'datasets',
    'cases',
    'agents',
    'agent_versions',
    'runs',
    'run_attempts',
    'results',
    'audit_events',
  ];

  /** Wraps every connection of a one-connection pool so each statement text is recorded. */
  function recordingPool(): { pool: pg.Pool; statements: string[] } {
    const statements: string[] = [];
    const pool = new pg.Pool({ connectionString: db.appUrl, max: 1 });
    pool.on('connect', (client) => {
      const target = client as unknown as { query: (...args: unknown[]) => unknown };
      const original = target.query.bind(client);
      target.query = (...args: unknown[]) => {
        const first = args[0];
        const text =
          typeof first === 'string' ? first : ((first as { text?: string } | null)?.text ?? '');
        statements.push(text.replace(/\s+/g, ' ').trim().toLowerCase());
        return original(...args);
      };
    });
    return { pool, statements };
  }

  const touchedTables = (statements: readonly string[]): string[] =>
    statements.filter((s) => /\b(from|into|update|join)\s+"?[a-z_]+"?/.test(s));

  it('control: org B really holds tenant data (owner-role row counts), and the recorder sees reads when access is granted', async () => {
    const counts = await owner.query<{ t: string; n: string }>(
      `SELECT 'memberships' AS t, count(*)::text AS n FROM memberships WHERE org_id = $1
       UNION ALL SELECT 'orgs', count(*)::text FROM orgs WHERE id = $1
       UNION ALL SELECT 'projects', count(*)::text FROM projects WHERE org_id = $1
       UNION ALL SELECT 'runs', count(*)::text FROM runs WHERE org_id = $1`,
      [orgB.orgId],
    );
    for (const row of counts.rows) expect(Number(row.n), `org B ${row.t}`).toBeGreaterThan(0);

    const rec = recordingPool();
    try {
      await withMember(
        rec.pool,
        { userId: outsider, orgId: orgB.orgId, action: 'org:read' },
        (repos) => repos.orgs.get(),
      );
      const tables = touchedTables(rec.statements).join(' | ');
      expect(tables).toContain('"memberships"');
      expect(tables).toContain('"orgs"');
    } finally {
      await rec.pool.end();
    }
  });

  it('a member of A entering B (app.org_id = B): the membership read is the only statement on any table, and it ends in NotFoundError', async () => {
    const rec = recordingPool();
    try {
      const probe = reached();
      await expect(
        withMember(
          rec.pool,
          { userId: users.owner, orgId: orgB.orgId, action: 'org:read' },
          probe.fn,
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
      expect(probe.fn).not.toHaveBeenCalled();

      const tables = touchedTables(rec.statements);
      expect(tables, rec.statements.join(' | ')).toHaveLength(1);
      expect(tables[0]).toMatch(/from "memberships"/);
      for (const other of TENANT_TABLES_OTHER_THAN_MEMBERSHIPS) {
        expect(
          rec.statements.some((s) => s.includes(`"${other}"`)),
          `a statement mentions "${other}"`,
        ).toBe(false);
      }
    } finally {
      await rec.pool.end();
    }
  });

  it('the membership read itself, under app.org_id = B as the app role, returns 0 rows although the owner role counts B rows', async () => {
    const rec = recordingPool();
    try {
      await expect(
        withMember(rec.pool, { userId: users.admin, orgId: orgB.orgId, action: 'org:read' }, () =>
          Promise.resolve(1),
        ),
      ).rejects.toBeInstanceOf(NotFoundError);
    } finally {
      await rec.pool.end();
    }
    const visible = await owner.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM memberships WHERE org_id = $1 AND user_id = $2',
      [orgB.orgId, users.admin],
    );
    expect(Number(visible.rows[0]?.n)).toBe(0); // the caller has no row there ...
    const all = await owner.query<{ n: string }>(
      'SELECT count(*)::text AS n FROM memberships WHERE org_id = $1',
      [orgB.orgId],
    );
    expect(Number(all.rows[0]?.n)).toBeGreaterThan(0); // ... while the org does have rows the app role could not see
  });
});

describe('authorisation happens before fn (I2, T2 at the DB door)', () => {
  const probed = Object.keys(MAY) as OrgAction[];

  it('the table is not vacuous: every probed action allows some role, and every write action denies some role', () => {
    for (const action of probed) {
      const allowed = MAY[action] ?? [];
      expect(allowed.length, action).toBeGreaterThan(0);
      if (!action.endsWith(':read')) expect(allowed.length, action).toBeLessThan(ALL_ROLES.length);
    }
  });

  it.each(probed)(
    '%s: denied roles get ForbiddenError, fn is not run, nothing is written',
    async (action) => {
      const before = await snapshotAll(owner, ALL_TABLES);
      for (const role of ALL_ROLES) {
        const allowed = MAY[action]?.includes(role) === true;
        const probe = reached();
        const outcome = await api
          .withMember({ userId: users[role], orgId: orgA.orgId, action }, probe.fn)
          .then(
            () => 'allowed' as const,
            (e: unknown) => e,
          );
        if (allowed) {
          expect(outcome, `${role} x ${action}`).toBe('allowed');
          expect(probe.fn).toHaveBeenCalledTimes(1);
        } else {
          expect(outcome, `${role} x ${action}`).toBeInstanceOf(ForbiddenError);
          expect((outcome as ForbiddenError).action).toBe(action);
          expect(probe.fn, `${role} x ${action}`).not.toHaveBeenCalled();
        }
      }
      expect(await snapshotAll(owner, ALL_TABLES)).toEqual(before);
    },
  );
});

describe('I1 / N07 (DB level): authorisation is re-read on every call, never cached', () => {
  it('removal takes effect on the very next call', async () => {
    const user = await seedUser(auth, 'removed-later');
    await seedMember(owner, orgA.orgId, user, 'admin');
    const call = (): Promise<string> =>
      api.withMember({ userId: user, orgId: orgA.orgId, action: 'project:update' }, () =>
        Promise.resolve('ok'),
      );
    expect(await call()).toBe('ok');
    expect(await call()).toBe('ok');
    await owner.query(
      "UPDATE memberships SET removed_at = now(), removed_by = 'harness' WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL",
      [orgA.orgId, user],
    );
    await expect(call()).rejects.toBeInstanceOf(NotFoundError);
  });

  it('demotion admin -> viewer: the next write is ForbiddenError, the next read still passes', async () => {
    const user = await seedUser(auth, 'demoted');
    await seedMember(owner, orgA.orgId, user, 'admin');
    const act = (action: OrgAction): Promise<string> =>
      api.withMember({ userId: user, orgId: orgA.orgId, action }, () => Promise.resolve('ok'));
    expect(await act('project:update')).toBe('ok');
    await owner.query(
      "UPDATE memberships SET role = 'viewer' WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL",
      [orgA.orgId, user],
    );
    await expect(act('project:update')).rejects.toBeInstanceOf(ForbiddenError);
    expect(await act('project:read')).toBe('ok');
  });

  it('promotion and re-adding are also seen at once (a removed user re-added as a NEW row gets back in)', async () => {
    const user = await seedUser(auth, 'readded');
    await seedMember(owner, orgA.orgId, user, 'viewer');
    const write = (): Promise<string> =>
      api.withMember({ userId: user, orgId: orgA.orgId, action: 'project:create' }, () =>
        Promise.resolve('ok'),
      );
    await expect(write()).rejects.toBeInstanceOf(ForbiddenError);
    await owner.query(
      "UPDATE memberships SET role = 'admin' WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL",
      [orgA.orgId, user],
    );
    expect(await write()).toBe('ok');
    await owner.query(
      "UPDATE memberships SET removed_at = now(), removed_by = 'harness' WHERE org_id = $1 AND user_id = $2 AND removed_at IS NULL",
      [orgA.orgId, user],
    );
    await expect(write()).rejects.toBeInstanceOf(NotFoundError);
    await seedMember(owner, orgA.orgId, user, 'owner');
    expect(await write()).toBe('ok');
  });
});

describe('membership writes exist only on the withMember door, only as members.{list,changeRole,remove,leave} (M2c-2 pin; replaces the M2b "offers no membership write" pin)', () => {
  const WRITE_NAMES = /member|role|audit/i;

  it('types: the context is read-only facts; TenantRepos has no members; the members repository has exactly four methods', () => {
    expectTypeOf<keyof MemberContext>().toEqualTypeOf<'role' | 'actor' | 'userId'>();
    expectTypeOf<keyof TenantRepos>().toEqualTypeOf<
      | 'orgs'
      | 'projects'
      | 'datasets'
      | 'cases'
      | 'agents'
      | 'agentVersions'
      | 'runs'
      | 'runAttempts'
      | 'results'
      | 'scores'
    >();
    expectTypeOf<keyof MemberRepos['members']>().toEqualTypeOf<
      'list' | 'changeRole' | 'remove' | 'leave'
    >();
    expectTypeOf<keyof MemberRepos>().toEqualTypeOf<keyof TenantRepos | 'members'>();
  });

  it('runtime, withMember door: the context has three keys; `members` is the only key matching member|role|audit; it has exactly the four methods', async () => {
    const seen = await api.withMember(
      { userId: users.owner, orgId: orgA.orgId, action: 'org:read' },
      (repos, member) =>
        Promise.resolve({
          member: Object.keys(member),
          repos: Object.keys(repos),
          members: Object.keys(repos.members),
        }),
    );
    expect(seen.member.sort()).toEqual(['actor', 'role', 'userId']);
    expect(seen.repos.filter((k) => WRITE_NAMES.test(k))).toEqual(['members']);
    expect(seen.members.sort()).toEqual(['changeRole', 'leave', 'list', 'remove']);
  });

  it('runtime, withTenant door (workers, fixtures): no repository key and no repository METHOD name matches member|role|audit', async () => {
    const seen = await api.withTenant(orgA.orgId, (repos) =>
      Promise.resolve(
        Object.entries(repos).map(([name, impl]) => ({
          name,
          methods: Object.keys(impl as object),
        })),
      ),
    );
    expect(seen.map((r) => r.name).filter((k) => WRITE_NAMES.test(k))).toEqual([]);
    for (const { name, methods } of seen) {
      expect(
        methods.filter((m) => WRITE_NAMES.test(m)),
        `withTenant repository ${name}`,
      ).toEqual([]);
    }
    expect(seen.length).toBe(10);
  });

  it('behaviour, withTenant door: calling every repository method with an unknown id never sends a statement that mentions "memberships"', async () => {
    const rec = recordingPool(db.appUrl);
    try {
      const names = await withTenant(rec.pool, orgA.orgId, (tx) =>
        Promise.resolve(
          Object.entries(buildRepos(tx, orgA.orgId)).flatMap(([repo, impl]) =>
            Object.keys(impl as object).map((method) => ({ repo, method })),
          ),
        ),
      );
      expect(names.length).toBeGreaterThan(30); // not vacuous
      for (const { repo, method } of names) {
        // a fresh transaction per call: a failing statement aborts only its own
        await withTenant(rec.pool, orgA.orgId, async (tx) => {
          const impl = (
            buildRepos(tx, orgA.orgId) as unknown as Record<
              string,
              Record<string, (...a: unknown[]) => Promise<unknown>>
            >
          )[repo];
          await impl?.[method]?.(freshId(), {}).catch(() => undefined);
        }).catch(() => undefined);
      }
      const mentioning = rec.statements.filter((s) => s.includes('"memberships"'));
      expect(mentioning, mentioning.join(' | ')).toEqual([]);
      expect(rec.statements.some((s) => /^select|^insert|^update/.test(s))).toBe(true);
    } finally {
      await rec.pool.end();
    }
  });
});

describe('N25: withMember leaves no tenant or user behind on the pooled connection', () => {
  async function bareBorrow(pool: pg.Pool): Promise<{
    pid: number;
    org: string | null;
    user: string | null;
    memberships: number;
  }> {
    const client = await pool.connect();
    try {
      const { rows } = await client.query<{ pid: number; org: string | null; usr: string | null }>(
        "SELECT pg_backend_pid() AS pid, current_setting('app.org_id', true) AS org, current_setting('app.user_id', true) AS usr",
      );
      const count = await client.query<{ n: string }>('SELECT count(*) AS n FROM memberships');
      return {
        pid: rows[0]?.pid ?? -1,
        org: rows[0]?.org ?? null,
        user: rows[0]?.usr ?? null,
        memberships: Number(count.rows[0]?.n),
      };
    } finally {
      client.release();
    }
  }
  const blank = (v: string | null): boolean => v === null || v === '';

  it('after success, after fn throwing, after ForbiddenError, after NotFoundError: same connection, clean', async () => {
    const single = new pg.Pool({ connectionString: db.appUrl, max: 1 });
    try {
      const first = await bareBorrow(single);
      const expectClean = async (label: string): Promise<void> => {
        const b = await bareBorrow(single);
        expect(b.pid, `${label}: the same physical connection must be reused`).toBe(first.pid);
        expect(blank(b.org), `${label}: app.org_id=${String(b.org)}`).toBe(true);
        expect(blank(b.user), `${label}: app.user_id=${String(b.user)}`).toBe(true);
        expect(b.memberships, `${label}: no tenant rows visible`).toBe(0);
      };
      const input = (userId: string, orgId: string, action: OrgAction) => ({
        userId,
        orgId,
        action,
      });

      await withMember(single, input(users.owner, orgA.orgId, 'org:read'), () =>
        Promise.resolve(1),
      );
      await expectClean('commit');
      await expect(
        withMember(single, input(users.owner, orgA.orgId, 'org:read'), () => {
          throw new Error('boom');
        }),
      ).rejects.toThrow('boom');
      await expectClean('fn throws');
      await expect(
        withMember(single, input(users.viewer, orgA.orgId, 'project:update'), () =>
          Promise.resolve(1),
        ),
      ).rejects.toBeInstanceOf(ForbiddenError);
      await expectClean('forbidden');
      await expect(
        withMember(single, input(users.owner, orgB.orgId, 'org:read'), () => Promise.resolve(1)),
      ).rejects.toBeInstanceOf(NotFoundError);
      await expectClean('not found');
    } finally {
      await single.end();
    }
  });

  it('overlapping calls for (A, member of A) and (B, member of B) only ever see their own org', async () => {
    const calls: Promise<{ expected: string; got: string | undefined }>[] = [];
    for (let i = 0; i < 60; i++) {
      const isA = i % 2 === 0;
      const expected = isA ? orgA.orgId : orgB.orgId;
      calls.push(
        api.withMember(
          { userId: isA ? users.owner : outsider, orgId: expected, action: 'org:read' },
          async (repos) => ({ expected, got: (await repos.orgs.get())?.id }),
        ),
      );
    }
    for (const r of await Promise.all(calls)) expect(r.got).toBe(r.expected);
  });
});
