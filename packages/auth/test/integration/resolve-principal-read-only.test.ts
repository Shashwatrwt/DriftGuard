import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { cookieHeaderFrom, openAuthEnv, signedInUser, TEST_PASSWORD } from '../support/auth-env.js';
import type { AuthEnv } from '../support/auth-env.js';
import { recordProbe } from '../support/probe-log.js';
import { tableUsage } from '../support/statements.js';

/**
 * Spec I5 for the session table (ADR 0017 item 19): `resolvePrincipal` is read-only on a LIVE session, fresh or past
 * `updateAge`. Two oracles: the row as the owner role sees it (expiry, update time; never the token) and the SQL the
 * auth pool issued (Drizzle logger). The positive control is Better Auth's own `getSession` on the same kind of aged
 * session: it MUST slide, otherwise the aging does not trigger a refresh and "unchanged" would mean nothing, and
 * disabling the refresh globally would be invisible.
 *
 * One path is NOT read-only and is pinned here as a characterization, not a goal: a cookie whose session already
 * expired makes `getSession` delete that dead row (`disableRefresh` does not guard it). It must delete exactly the
 * presented row and look, to the caller, exactly like no cookie at all.
 */
const FIVE_DAYS = 5 * 24 * 3600;
let env: AuthEnv;

beforeAll(async () => {
  env = await openAuthEnv();
});
afterAll(async () => {
  await env.close();
});

interface Row {
  id: string;
  user_id: string;
  e: string;
  u: string;
}

/** Every session row: id, owner, expiry and update time as text. */
async function allRows(): Promise<Row[]> {
  const res = await env.owner.query<Row>(
    'SELECT id, user_id, expires_at::text AS e, updated_at::text AS u FROM auth_sessions ORDER BY id',
  );
  return res.rows;
}

const userIdOf = async (email: string): Promise<string> => {
  const res = await env.owner.query<{ id: string }>('SELECT id FROM auth_users WHERE email = $1', [
    email,
  ]);
  const id = res.rows[0]?.id;
  if (id === undefined) throw new Error('unknown test user');
  return id;
};

async function rowsOf(email: string): Promise<Row[]> {
  const id = await userIdOf(email);
  return (await allRows()).filter((r) => r.user_id === id);
}

async function age(email: string, secondsFromNow: number): Promise<void> {
  const res = await env.owner.query(
    `UPDATE auth_sessions SET expires_at = now() + make_interval(secs => $2)
     WHERE user_id = (SELECT id FROM auth_users WHERE email = $1)`,
    [email, secondsFromNow],
  );
  if (res.rowCount !== 1) throw new Error('aging changed no single row');
}

/** What the auth pool did to `auth_sessions` since statement number `mark`. */
function sessionWrites(mark: number) {
  const usage = tableUsage(env.statements.slice(mark)).auth_sessions;
  return {
    updateColumns: usage?.updateColumns ?? [],
    deletes: usage?.deletes ?? 0,
    inserts: usage?.insertColumns ?? [],
  };
}

describe('resolvePrincipal on a live session writes nothing', () => {
  it('fresh session, twice: principal found, row and SQL log untouched', async () => {
    const { email, cookie } = await signedInUser(env);
    const before = await rowsOf(email);
    expect(before).toHaveLength(1);
    const mark = env.statements.length;
    const first = await env.instance.resolvePrincipal({ cookie });
    const second = await env.instance.resolvePrincipal({ cookie });
    expect(first?.userId).toBe(second?.userId);
    expect(first, 'a fresh session must authenticate').not.toBeNull();
    expect(await rowsOf(email)).toEqual(before);
    expect(sessionWrites(mark)).toEqual({ updateColumns: [], deletes: 0, inserts: [] });
  });

  it('aged session (expiry 5 d ahead, past updateAge), twice: still authenticates, row and SQL log untouched', async () => {
    const { email, cookie } = await signedInUser(env);
    await age(email, FIVE_DAYS);
    const before = await rowsOf(email);
    const mark = env.statements.length;
    const first = await env.instance.resolvePrincipal({ cookie });
    const second = await env.instance.resolvePrincipal({ cookie });
    const after = await rowsOf(email);
    recordProbe('SRO.aged', {
      expiresBefore: before[0]?.e,
      expiresAfter: after[0]?.e,
      updatedBefore: before[0]?.u,
      updatedAfter: after[0]?.u,
      writes: sessionWrites(mark),
    });
    expect(first, 'the aged session must still authenticate').not.toBeNull();
    expect(second, 'and again on the second call').not.toBeNull();
    expect(after, 'resolvePrincipal slid the session row').toEqual(before);
    expect(sessionWrites(mark), 'resolvePrincipal wrote auth_sessions').toEqual({
      updateColumns: [],
      deletes: 0,
      inserts: [],
    });
  });

  it("control: Better Auth's own getSession on an aged session DOES slide (sliding is not disabled globally)", async () => {
    const { email, cookie } = await signedInUser(env);
    await age(email, FIVE_DAYS);
    const before = await rowsOf(email);
    const mark = env.statements.length;
    const own = await env.auth.api.getSession({ headers: new Headers({ cookie }) });
    const after = await rowsOf(email);
    recordProbe('SRO.control', {
      expiresBefore: before[0]?.e,
      expiresAfter: after[0]?.e,
      writes: sessionWrites(mark),
    });
    expect(own, 'the control session must authenticate').not.toBeNull();
    expect(after, 'the control did not slide: aging does not trigger a refresh').not.toEqual(
      before,
    );
    expect(sessionWrites(mark).updateColumns).toEqual(['expires_at', 'updated_at']);
  });
});

describe('expired session: Better Auth deletes the presented dead row (documented exception, pinned)', () => {
  it('deletes exactly the presented row, and answers as it does for no cookie at all', async () => {
    const x = await signedInUser(env);
    const second = await env.auth.api.signInEmail({
      body: { email: x.email, password: TEST_PASSWORD },
      asResponse: true,
    });
    const cookie2 = cookieHeaderFrom(second);
    const y = await signedInUser(env);
    expect(await rowsOf(x.email)).toHaveLength(2);

    // Expire only X's NEWEST row (the one `cookie2` names).
    const aged = await env.owner.query(
      `UPDATE auth_sessions SET expires_at = now() - interval '1 hour'
       WHERE id = (SELECT id FROM auth_sessions
                   WHERE user_id = (SELECT id FROM auth_users WHERE email = $1)
                   ORDER BY created_at DESC, id DESC LIMIT 1)`,
      [x.email],
    );
    expect(aged.rowCount).toBe(1);
    const before = await allRows();

    // No cookie: null, and no statement against auth_sessions at all.
    const markNone = env.statements.length;
    const none = await env.instance.resolvePrincipal({});
    expect(none).toBeNull();
    expect(sessionWrites(markNone)).toEqual({ updateColumns: [], deletes: 0, inserts: [] });
    expect(await allRows()).toEqual(before);

    // Expired cookie: null (the same answer), one delete, and only that row is gone.
    const mark = env.statements.length;
    const expired = await env.instance.resolvePrincipal({ cookie: cookie2 });
    const after = await allRows();
    const gone = before.filter((row) => !after.some((a) => a.id === row.id));
    recordProbe('SRO.expired', {
      principal: expired,
      writes: sessionWrites(mark),
      rowsBefore: before.length,
      rowsAfter: after.length,
    });
    expect(expired, 'an expired session must look like no session').toBe(none);
    expect(sessionWrites(mark)).toEqual({ updateColumns: [], deletes: 1, inserts: [] });
    expect(gone, 'exactly one row may disappear').toHaveLength(1);
    expect(after.length).toBe(before.length - 1);
    expect(gone[0]?.user_id, 'the row that went was the presented one: X, not Y').toBe(
      await userIdOf(x.email),
    );
    // Every other row (X's other session, Y's session, everyone else's) has identical values.
    expect(after).toEqual(before.filter((row) => row.id !== gone[0]?.id));

    // X's other session still authenticates, and so does Y's.
    expect(await env.instance.resolvePrincipal({ cookie: x.cookie })).not.toBeNull();
    expect(await env.instance.resolvePrincipal({ cookie: y.cookie })).not.toBeNull();
  });
});
