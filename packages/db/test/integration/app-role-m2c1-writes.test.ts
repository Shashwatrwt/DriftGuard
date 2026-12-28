import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { createTestDatabase, newId, rawAppTx, seedUser } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * M2c-1 / spec §3.2 (F1 of the plan): the grants that exist already suffice for the new writes, and no more. The
 * privilege SNAPSHOT is `privilege-snapshot-vs-spec.test.ts` (unchanged); this file shows the app role really performs
 * each write the slice needs, and still cannot touch the immutable columns. If one of the allowed writes ever fails with
 * 42501 the slice must STOP and report a spec amendment.
 */
let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let orgId: string;
let projectId: string;

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 2 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 1 });
  const database: Database = createDatabase(db.appUrl, { maxConnections: 2 });
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  const userId = await seedUser(auth, 'grants');
  await auth.end();
  orgId = (await database.createOrgWithOwner(userId, { slug: 'grants', name: 'Grants' })).orgId;
  // Fixture through the unaudited withTenant door: this file is about privileges, not audit.
  projectId = await database.withTenant(
    orgId,
    async (r) => (await r.projects.create({ slug: 'g', name: 'G' })).id,
  );
  await database.close();
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end()]);
  await db.drop();
});

const run = (sql: string, params: unknown[] = []) =>
  rawAppTx(app, { orgId }, (c) => c.query(sql, params).then(() => undefined));

describe('the app role performs each write of the slice', () => {
  it('UPDATE orgs SET name', async () => {
    expect(await run('UPDATE orgs SET name = $1 WHERE id = $2', ['n', orgId])).toBeNull();
  });
  it('UPDATE projects SET name, gate_policy, archived_at', async () => {
    expect(
      await run(
        `UPDATE projects SET name = 'x', gate_policy = '{"schema_version":1,"on_inconclusive":"block"}', archived_at = now() WHERE id = $1`,
        [projectId],
      ),
    ).toBeNull();
  });
  it('INSERT projects, and audit_events for each action the slice emits', async () => {
    expect(
      await run(
        `INSERT INTO projects (org_id, id, slug, name, gate_policy) VALUES ($1, $2, 'ins', 'Ins', '{"schema_version":1,"on_inconclusive":"neutral"}')`,
        [orgId, newId()],
      ),
    ).toBeNull();
    for (const action of ['org.updated', 'project.created', 'project.updated']) {
      expect(
        await run(
          `INSERT INTO audit_events (org_id, id, actor, action, target_type, details) VALUES ($1, $2, 'test', $3, 'org', '{}')`,
          [orgId, newId(), action],
        ),
        action,
      ).toBeNull();
    }
  });
});

describe('and still cannot change what is immutable (42501)', () => {
  it.each([
    ['orgs.slug', 'UPDATE orgs SET slug = $1 WHERE id = $2', ['hijack']],
    ['projects.slug', 'UPDATE projects SET slug = $1 WHERE id = $2', ['hijack']],
    ['projects.org_id', 'UPDATE projects SET org_id = $1 WHERE id = $2', [newId()]],
    [
      'projects.created_at',
      'UPDATE projects SET created_at = now() - $1::interval WHERE id = $2',
      ['1 day'],
    ],
  ])('%s', async (_name, sql, first) => {
    const target = _name.startsWith('orgs') ? orgId : projectId;
    expect((await run(sql, [...first, target]))?.code).toBe('42501');
  });
});
