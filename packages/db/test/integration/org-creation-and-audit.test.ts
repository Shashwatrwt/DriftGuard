import { AUDIT_ACTIONS, AUDIT_DETAILS } from '@driftguard/core';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { createOrgWithOwner } from '../../src/org/create-org-with-owner.js';
import {
  ALL_TABLES,
  createTestDatabase,
  newId,
  pgError,
  rawAppTx,
  seedUser,
  snapshotAll,
} from '../harness/index.js';
import type { TestDb } from '../harness/index.js';

/**
 * N08 (database part) and N24 (database part), M2 spec §8, §3.4, §7, invariant I4.
 *  - one create = exactly one org, one owner membership, two audit rows; the org id is server-generated;
 *  - events are written in the same transaction: a fault injected AFTER the audit insert rolls back state AND events;
 *  - audit_events is INSERT/SELECT only for the app role; its CHECK rejects an unknown action.
 * Read-backs and the fault triggers use the OWNER role (named exceptions: the app role cannot create triggers, and
 * the owner sees every tenant).
 */
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

let db: TestDb;
let app: pg.Pool;
let owner: pg.Pool;
let auth: pg.Pool;
let user: string;

beforeAll(async () => {
  db = await createTestDatabase();
  app = new pg.Pool({ connectionString: db.appUrl, max: 3 });
  owner = new pg.Pool({ connectionString: db.ownerUrl, max: 2 });
  auth = new pg.Pool({ connectionString: db.authUrl, max: 1 });
  user = await seedUser(auth, 'creator');
});
afterAll(async () => {
  await Promise.all([app.end(), owner.end(), auth.end()]);
  await db.drop();
});

describe('N08 (DB part): createOrgWithOwner writes one org, one owner membership, two audit rows', () => {
  it('creates exactly that, with a server-generated UUIDv7 id', async () => {
    const before = await snapshotAll(owner, ALL_TABLES);
    const { orgId, membershipId } = await createOrgWithOwner(app, user, {
      slug: 'acme',
      name: 'Acme',
    });
    expect(orgId).toMatch(UUID_V7);
    expect(membershipId).toMatch(UUID_V7);

    const orgs = await owner.query('SELECT id, slug, name FROM orgs WHERE id = $1', [orgId]);
    expect(orgs.rows).toEqual([{ id: orgId, slug: 'acme', name: 'Acme' }]);

    const members = await owner.query('SELECT * FROM memberships WHERE org_id = $1', [orgId]);
    expect(members.rows).toHaveLength(1);
    expect(members.rows[0]).toMatchObject({
      org_id: orgId,
      id: membershipId,
      user_id: user,
      role: 'owner',
      created_by: `user:${user}`,
      removed_at: null,
      removed_by: null,
    });

    const events = await owner.query<{
      action: string;
      actor: string;
      target_type: string;
      target_id: string;
      request_id: string | null;
      details: unknown;
    }>('SELECT * FROM audit_events WHERE org_id = $1 ORDER BY action', [orgId]);
    expect(events.rows.map((e) => e.action)).toEqual(['member.added', 'org.created']);
    for (const e of events.rows) {
      expect(e.actor).toBe(`user:${user}`);
      expect(e.request_id).toBeNull();
    }
    const [added, created] = events.rows;
    expect(created).toMatchObject({ target_type: 'org', target_id: orgId });
    expect(added).toMatchObject({ target_type: 'membership', target_id: membershipId });
    expect(AUDIT_DETAILS['org.created'].parse(created?.details)).toEqual({ slug: 'acme' });
    expect(AUDIT_DETAILS['member.added'].parse(added?.details)).toEqual({
      userId: user,
      role: 'owner',
      via: 'org_creation',
    });

    // Nothing else changed anywhere: the only differences are the four new rows.
    const after = await snapshotAll(owner, ALL_TABLES);
    const grew = Object.entries(after)
      .filter(([t, s]) => s.rows !== before[t]?.rows)
      .map(([t, s]) => `${t}+${String(s.rows - (before[t]?.rows ?? 0))}`)
      .sort();
    expect(grew).toEqual(['audit_events+2', 'memberships+1', 'orgs+1']);
  });

  it('two creates get different ids; the same user may own several orgs', async () => {
    const a = await createOrgWithOwner(app, user, { slug: 'one', name: 'One' });
    const b = await createOrgWithOwner(app, user, { slug: 'two', name: 'Two' });
    expect(a.orgId).not.toBe(b.orgId);
  });

  it('org creation produces exactly org.created and member.added (N24 for the whole registry: audit-actions-produced.test.ts)', async () => {
    const { rows } = await owner.query<{ action: string }>(
      'SELECT DISTINCT action FROM audit_events ORDER BY action',
    );
    const mine = ['member.added', 'org.created'];
    expect(rows.map((r) => r.action)).toEqual(mine);
    for (const action of mine) expect(AUDIT_ACTIONS).toContain(action);
  });
});

describe('N24: a fault after the audit insert rolls back BOTH state and events', () => {
  let fault: TestDb;
  let faultApp: pg.Pool;
  let faultOwner: pg.Pool;
  let faultUser: string;

  beforeAll(async () => {
    fault = await createTestDatabase();
    faultApp = new pg.Pool({ connectionString: fault.appUrl, max: 2 });
    faultOwner = new pg.Pool({ connectionString: fault.ownerUrl, max: 2 });
    const faultAuth = new pg.Pool({ connectionString: fault.authUrl, max: 1 });
    faultUser = await seedUser(faultAuth, 'fault');
    await faultAuth.end();
    await faultOwner.query(`
      CREATE FUNCTION inject_fault() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'injected fault after audit insert' USING ERRCODE = 'P0001'; END $$`);
  });
  afterAll(async () => {
    await Promise.all([faultApp.end(), faultOwner.end()]);
    await fault.drop();
  });

  const attempt = async (slug: string) => {
    const before = await snapshotAll(faultOwner, ALL_TABLES);
    const error = await pgError(() =>
      createOrgWithOwner(faultApp, faultUser, { slug, name: slug }),
    );
    return { before, error, after: await snapshotAll(faultOwner, ALL_TABLES) };
  };

  it('control: with no fault the same call succeeds (so the failures below are caused by the fault)', async () => {
    const { before, error, after } = await attempt('control');
    expect(error).toBeNull();
    expect(after.audit_events?.rows).toBe((before.audit_events?.rows ?? 0) + 2);
  });

  it('immediate fault: raised by the insert of the LAST audit row; org, membership, org.created and the failing row are all rolled back', async () => {
    await faultOwner.query(`CREATE TRIGGER inject AFTER INSERT ON audit_events
      FOR EACH ROW WHEN (NEW.action = 'member.added') EXECUTE FUNCTION inject_fault()`);
    try {
      const { before, error, after } = await attempt('immediate');
      expect(error?.message).toMatch(/injected fault after audit insert/);
      expect(after).toEqual(before);
      const slug = await faultOwner.query("SELECT 1 FROM orgs WHERE slug = 'immediate'");
      expect(slug.rowCount).toBe(0);
    } finally {
      await faultOwner.query('DROP TRIGGER inject ON audit_events');
    }
  });

  it('deferred fault: raised at COMMIT, after every statement ran; still nothing persists', async () => {
    await faultOwner.query(`CREATE CONSTRAINT TRIGGER inject_commit AFTER INSERT ON audit_events
      DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (NEW.action = 'member.added')
      EXECUTE FUNCTION inject_fault()`);
    try {
      const { before, error, after } = await attempt('deferred');
      expect(error?.message).toMatch(/injected fault after audit insert/);
      expect(after).toEqual(before);
    } finally {
      await faultOwner.query('DROP TRIGGER inject_commit ON audit_events');
    }
  });
});

describe('audit_events: INSERT and SELECT only for the app role; the CHECK knows the actions', () => {
  let orgId: string;
  beforeAll(async () => {
    orgId = (await createOrgWithOwner(app, user, { slug: 'audited', name: 'Audited' })).orgId;
  });

  const insertEvent = (action: string) => (c: pg.PoolClient) =>
    c
      .query(
        `INSERT INTO audit_events (org_id, id, actor, action, target_type, details)
         VALUES ($1, $2, 'test', $3, 'org', '{}')`,
        [orgId, newId(), action],
      )
      .then(() => undefined);

  it('the app role can INSERT and SELECT an event for its own org', async () => {
    expect(await rawAppTx(app, { orgId }, insertEvent('org.created'))).toBeNull();
    const n = await rawAppTx(app, { orgId }, async (c) => {
      const { rows } = await c.query('SELECT 1 FROM audit_events');
      expect(rows.length).toBeGreaterThanOrEqual(3);
    });
    expect(n).toBeNull();
  });

  it('UPDATE, DELETE and TRUNCATE are refused with 42501 (privilege), with the tenant set', async () => {
    for (const statement of [
      "UPDATE audit_events SET actor = 'forged'",
      "UPDATE audit_events SET details = '{}'",
      'DELETE FROM audit_events',
      'TRUNCATE audit_events',
    ]) {
      const error = await rawAppTx(app, { orgId }, (c) => c.query(statement).then(() => undefined));
      expect(error?.code, statement).toBe('42501');
    }
  });

  it('an unknown action is rejected by the CHECK (23514, audit_events_action_check)', async () => {
    const error = await rawAppTx(app, { orgId }, insertEvent('member.exploded'));
    expect(error).toMatchObject({ code: '23514', constraint: 'audit_events_action_check' });
  });

  it('an unknown role is rejected by memberships_role_check (owner role: the guard would reject it first for the app role)', async () => {
    const error = await pgError(() =>
      owner.query(
        `INSERT INTO memberships (org_id, id, user_id, role, created_by) VALUES ($1, $2, $3, 'root', 'test')`,
        [orgId, newId(), user],
      ),
    );
    expect(error).toMatchObject({ code: '23514', constraint: 'memberships_role_check' });
  });
});
