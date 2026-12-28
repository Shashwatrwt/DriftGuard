import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase, NotFoundError } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { buildMemberRepos } from '../../src/repo/member-repos.js';
import { projectRepo } from '../../src/repo/tenancy-repos.js';
import { projects } from '../../src/schema/index.js';
import { createTestDatabase, seedUser, snapshotAll } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * The APPLICATION-level tenant filter of the project repository, shown without RLS (M2c-1, sabotage S4).
 * Through HTTP and through `driftguard_app`, row-level security already hides another org's project, so a repository
 * that forgot its `org_id` filter would still pass N01 (the 2b-2 finding, S5a). Here the repositories run on a
 * transaction of the OWNER role, which has BYPASSRLS: nothing but the repository's own `org_id` predicate separates org A
 * from org B. NAMED HARNESS EXCEPTION (owner role; the harness creates it with BYPASSRLS).
 */
let db: TestDb;
let database: Database;
let owner: pg.Pool;
let ownerDb: NodePgDatabase;
let userA: string;
let orgA: string;
let orgB: string;
let projectB: string;
let slugB: string;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 3 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  ownerDb = drizzle(owner);
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  userA = await seedUser(auth, 'a');
  const userB = await seedUser(auth, 'b');
  await auth.end();
  orgA = (await database.createOrgWithOwner(userA, { slug: 'org-a', name: 'A' })).orgId;
  orgB = (await database.createOrgWithOwner(userB, { slug: 'org-b', name: 'B' })).orgId;
  slugB = 'project-b';
  // Fixtures through the unaudited withTenant door: this file is about the repository's own org filter.
  projectB = await database.withTenant(
    orgB,
    async (r) => (await r.projects.create({ slug: slugB, name: 'Project B' })).id,
  );
  await database.withTenant(orgA, (r) =>
    r.projects.create({ slug: 'project-a', name: 'Project A' }),
  );
});
afterAll(async () => {
  await database.close();
  await owner.end();
  await db.drop();
});

describe('control: the owner transaction really sees both orgs (so the filter is the only separation)', () => {
  it('an unfiltered select returns the projects of both orgs', async () => {
    const rows = await ownerDb.transaction((tx) => tx.select().from(projects));
    expect(new Set(rows.map((r) => r.orgId))).toEqual(new Set([orgA, orgB]));
  });
});

describe('projectRepo of org A, no RLS, org B ids and slugs', () => {
  it('get(B project id) is null, getBySlug(B slug) is null, list() holds only A', async () => {
    await ownerDb.transaction(async (tx) => {
      const repo = projectRepo(tx, orgA);
      expect(await repo.get(projectB)).toBeNull();
      expect(await repo.getBySlug(slugB)).toBeNull();
      expect((await repo.list({ includeArchived: true })).map((p) => p.orgId)).toEqual([orgA]);
    });
  });

  it('update(B project id) is NotFoundError and B is byte-identical afterwards', async () => {
    const before = await snapshotAll(owner, ['projects', 'audit_events']);
    await expect(
      ownerDb.transaction((tx) => projectRepo(tx, orgA).update(projectB, { name: 'hijacked' })),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await snapshotAll(owner, ['projects', 'audit_events'])).toEqual(before);
  });

  it('the audited update of org A on B project id is NotFoundError and writes no audit row', async () => {
    const before = await snapshotAll(owner, ['projects', 'audit_events']);
    await expect(
      ownerDb.transaction((tx) =>
        buildMemberRepos(
          tx,
          orgA,
          { role: 'owner', actor: `user:${userA}`, userId: userA },
          {},
        ).projects.update(projectB, { name: 'hijacked' }),
      ),
    ).rejects.toBeInstanceOf(NotFoundError);
    expect(await snapshotAll(owner, ['projects', 'audit_events'])).toEqual(before);
  });
});
