import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AUDIT_RULES, runAudit } from '../../src/audit/audit.js';
import type { AuditViolation } from '../../src/audit/audit.js';
import { createDatabase, LastOwnerError } from '../../src/index.js';
import type { Database } from '../../src/index.js';
import { createTestDatabase, newId, seedMember, seedUser } from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * N22 and rule A1 (M2 spec §7, plan §8): `db:audit` reports every organisation that has memberships and no ACTIVE owner.
 * This is the DETECTIVE backstop of the last-owner invariant: the repository prevents the state, the database does not
 * (there is no trigger, ADR 0016/0017), so a writer that bypasses the repository (the owner role, a future code path) is
 * only caught here. The tamper below uses the OWNER role, a named harness exception.
 *
 * Edge decided from the spec wording ("removed rows count as memberships"): an org whose only owner is soft-removed IS
 * reported, also when nobody else is left. An org with NO membership row at all is not reported (a brand-new org row
 * created by the M1 bootstrap path has none yet).
 */
let db: TestDb;
let owner: pg.Pool;
let database: Database;
const u = {} as Record<'a' | 'b' | 'c' | 'd', string>;

beforeAll(async () => {
  db = await createTestDatabase();
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  database = createDatabase(db.appUrl, { maxConnections: 2 });
  const auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  for (const k of ['a', 'b', 'c', 'd'] as const) u[k] = await seedUser(auth, `a1${k}`);
  await auth.end();
});
afterAll(async () => {
  await database.close();
  await owner.end();
  await db.drop();
});

async function newOrg(label: string): Promise<string> {
  const id = newId();
  await owner.query('INSERT INTO orgs (id, slug, name) VALUES ($1, $2, $3)', [id, label, label]);
  return id;
}
const a1 = async (): Promise<AuditViolation[]> =>
  (await runAudit(db.ownerUrl)).filter((v) => v.rule === 'A1');

describe('rule A1: orgs with memberships and no active owner', () => {
  const orgs = {} as Record<string, string>;

  it('registry: A1 is a read-only SQL rule on the orgs table and says what it checks', () => {
    const rule = AUDIT_RULES.find((r) => r.id === 'A1');
    expect(rule?.table).toBe('orgs');
    expect(rule?.sql).not.toBeNull();
    expect(rule?.description).toMatch(/active owner/i);
  });

  it('a clean database reports nothing: healthy org, org with no membership row, a removed owner next to an active one, a sole owner who is refused', async () => {
    orgs.healthy = await newOrg('a1-healthy');
    await seedMember(owner, orgs.healthy, u.a, 'owner');
    await seedMember(owner, orgs.healthy, u.b, 'member');

    orgs.empty = await newOrg('a1-empty'); // no membership row at all

    orgs.removedPlusActive = await newOrg('a1-removed-plus-active');
    await seedMember(owner, orgs.removedPlusActive, u.a, 'owner', true);
    await seedMember(owner, orgs.removedPlusActive, u.b, 'owner');

    orgs.sole = await newOrg('a1-sole');
    await seedMember(owner, orgs.sole, u.c, 'owner');
    await seedMember(owner, orgs.sole, u.d, 'admin');
    // the repository refuses to remove the last owner, so the state stays clean after the attempt
    await expect(
      database.withMember({ userId: u.c, orgId: orgs.sole, action: 'member:leave' }, (r) =>
        r.members.leave(),
      ),
    ).rejects.toBeInstanceOf(LastOwnerError);

    expect(await a1()).toEqual([]);
  });

  it('N22: tampering with the owner role (soft-remove the only owner; demote the only owner; remove the only member) is reported, exactly those orgs, ids and counts only', async () => {
    db.allowAuditViolations('N22 tampers three orgs on purpose (owner role, harness exception)');

    orgs.removedOwner = await newOrg('a1-t-removed-owner');
    await seedMember(owner, orgs.removedOwner, u.a, 'owner');
    await seedMember(owner, orgs.removedOwner, u.b, 'admin');
    await owner.query(
      "UPDATE memberships SET removed_at = now(), removed_by = 'tamper' WHERE org_id = $1 AND role = 'owner'",
      [orgs.removedOwner],
    );

    orgs.demoted = await newOrg('a1-t-demoted');
    await seedMember(owner, orgs.demoted, u.a, 'owner');
    await seedMember(owner, orgs.demoted, u.c, 'member');
    await owner.query(
      "UPDATE memberships SET role = 'admin' WHERE org_id = $1 AND role = 'owner'",
      [orgs.demoted],
    );

    orgs.onlyRemoved = await newOrg('a1-t-only-removed');
    await seedMember(owner, orgs.onlyRemoved, u.d, 'owner', true); // the sole row is a removed owner

    const found = await a1();
    expect(
      found
        .map((v) => ({ rule: v.rule, table: v.table, orgId: v.orgId, id: v.id }))
        .sort((x, y) => x.id.localeCompare(y.id)),
    ).toEqual(
      [orgs.removedOwner, orgs.demoted, orgs.onlyRemoved]
        .map((id) => ({ rule: 'A1', table: 'orgs', orgId: id, id }))
        .sort((x, y) => x.id.localeCompare(y.id)),
    );
    // never a name, an email or a user id: counts only
    for (const v of found)
      expect(v.detail).toMatch(/^memberships \d+, active \d+, active owners 0$/);
    const byOrg = new Map(found.map((v) => [v.orgId, v.detail]));
    expect(byOrg.get(orgs.removedOwner)).toBe('memberships 2, active 1, active owners 0');
    expect(byOrg.get(orgs.demoted)).toBe('memberships 2, active 2, active owners 0');
    expect(byOrg.get(orgs.onlyRemoved)).toBe('memberships 1, active 0, active owners 0');
    // the healthy orgs of the previous test are still not reported
    expect(found.map((v) => v.orgId)).not.toContain(orgs.healthy);
    expect(found.map((v) => v.orgId)).not.toContain(orgs.empty);
    expect(found.map((v) => v.orgId)).not.toContain(orgs.removedPlusActive);
    expect(found.map((v) => v.orgId)).not.toContain(orgs.sole);
  });

  it('A1 is read only: the audit changed no row', async () => {
    const before = await owner.query<{ h: string }>(
      "SELECT md5(string_agg(m::text, '|' ORDER BY m::text)) AS h FROM memberships m",
    );
    await a1();
    const after = await owner.query<{ h: string }>(
      "SELECT md5(string_agg(m::text, '|' ORDER BY m::text)) AS h FROM memberships m",
    );
    expect(after.rows).toEqual(before.rows);
  });
});
