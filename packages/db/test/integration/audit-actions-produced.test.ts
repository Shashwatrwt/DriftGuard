import { AUDIT_ACTIONS } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createDatabase } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { createTestDatabase, seedMember, seedUser } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * N24 part 1 (spec §8): every `AUDIT_ACTIONS` entry is produced by at least one integration test. Each integration file
 * owns a database, so "at least one test somewhere" cannot be read from one table; this file therefore drives EVERY
 * emitter through its real door on ONE database and requires the distinct actions to equal the registry exactly.
 * M2c-2 added the three member actions; their emitters are driven below with a second and third user.
 */
let db: TestDb;
let database: Database;
let owner: pg.Pool;

beforeAll(async () => {
  db = await createTestDatabase();
  database = createDatabase(db.appUrl, { maxConnections: 3 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
});
afterAll(async () => {
  await database.close();
  await owner.end();
  await db.drop();
});

describe('N24: the registry and the emitters agree', () => {
  it('driving every emitter once produces exactly the actions of AUDIT_ACTIONS', async () => {
    const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
    const userId = await seedUser(auth, 'producer');
    await auth.end();
    const { orgId } = await database.createOrgWithOwner(userId, {
      slug: 'producer',
      name: 'Producer',
    });
    await database.withMember({ userId, orgId, action: 'org:update' }, (r) =>
      r.orgs.update({ name: 'Producer 2' }),
    );
    const project = await database.withMember({ userId, orgId, action: 'project:create' }, (r) =>
      r.projects.create({ slug: 'p', name: 'P' }),
    );
    await database.withMember({ userId, orgId, action: 'project:update' }, (r) =>
      r.projects.update(project.id, { name: 'P 2' }),
    );
    // The three member actions: a second user is added by the OWNER role (harness exception), then changed, removed, left.
    const auth2 = new pg.Pool({ connectionString: db.authUrl, max: 1 });
    const [m1, m2] = [await seedUser(auth2, 'm1'), await seedUser(auth2, 'm2')];
    await auth2.end();
    await seedMember(owner, orgId, m1, 'member');
    await seedMember(owner, orgId, m2, 'member');
    await database.withMember({ userId, orgId, action: 'member:role_change' }, (r) =>
      r.members.changeRole({ userId: m1, role: 'viewer', sessionCreatedAt: new Date() }),
    );
    await database.withMember({ userId, orgId, action: 'member:remove' }, (r) =>
      r.members.remove({ userId: m1, sessionCreatedAt: new Date() }),
    );
    await database.withMember({ userId: m2, orgId, action: 'member:leave' }, (r) =>
      r.members.leave(),
    );
    const { rows } = await owner.query<{ action: string }>(
      'SELECT DISTINCT action FROM audit_events ORDER BY action',
    );
    expect(rows.map((r) => r.action)).toEqual([...AUDIT_ACTIONS].sort());
  });
});
