import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  readSessionsByUrl,
  seedMemberByUrl,
  setNewestSessionExpiryByUrl,
  setSessionExpiryByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { assertSharedActorsIntact, openActors, ROLES } from '../support/actors.js';
import type { Actor, Actors } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import { recordProbe } from '../support/probe-log.js';
import { sameResponse } from '../support/route-cases.js';
import {
  addressBook,
  cookieHeader,
  openStack,
  registerVerified,
  signIn,
  uniqueEmail,
} from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * Probe P-B3 (spec I5, ADR 0017 item 19): `resolvePrincipal` passes Better Auth's per-call `disableRefresh`, so our
 * routes do not write `auth_sessions` on a live session, fresh or aged past `updateAge` (1 d). Rows are read by
 * owner-role SQL (expiry and update time only; never the token). The positive control is Better Auth's own
 * `GET /api/auth/get-session` on the SAME aged session: it must still slide, otherwise the aging helper is wrong, or
 * sliding was disabled globally, and nothing below would mean what it says.
 *
 * One write remains and is pinned, not hidden: a request carrying an already EXPIRED session cookie makes Better Auth
 * delete that dead row (the `disableRefresh` flag does not guard it). It must look exactly like no cookie and must
 * delete only the presented row.
 */
const FIVE_DAYS = 5 * 24 * 3600;
const ONE_HOUR_AGO = -3600;
let stack: Stack;
let actors: Actors;

beforeAll(async () => {
  stack = await openStack();
  actors = await openActors(stack, 23);
});
afterAll(async () => {
  try {
    await assertSharedActorsIntact(stack, actors);
  } finally {
    await actors.close();
    await stack.close();
  }
});

const sessions = (actor: Actor) => readSessionsByUrl(stack.db.ownerUrl, actor.userId);

async function measure(actor: Actor, path: string, repeat = 1) {
  const before = await sessions(actor);
  const setCookies: number[] = [];
  const statuses: number[] = [];
  for (let i = 0; i < repeat; i += 1) {
    const res = await stack.request({
      path,
      headers: { cookie: actor.cookie },
      from: actor.address,
    });
    statuses.push(res.status);
    setCookies.push(res.setCookie.length);
  }
  const after = await sessions(actor);
  return {
    before,
    after,
    statuses,
    setCookies,
    changed: JSON.stringify(before) !== JSON.stringify(after),
  };
}

describe('P-B3: session sliding from our GET routes', () => {
  it('fresh session: our GET routes leave the auth_sessions row untouched', async () => {
    const actor = actors.A.users.viewer;
    const me = await measure(actor, '/api/me', 2);
    const org = await measure(actor, `/api/orgs/${actors.A.orgId}`, 2);
    expect(me.before).toHaveLength(1);
    expect(me.statuses).toEqual([200, 200]);
    expect(org.statuses).toEqual([200, 200]);
    recordProbe('P-B3.fresh', {
      meChanged: me.changed,
      orgChanged: org.changed,
      meSetCookies: me.setCookies,
      orgSetCookies: org.setCookies,
    });
    expect(me.changed, 'GET /api/me wrote the session row of a fresh session').toBe(false);
    expect(org.changed, 'GET /api/orgs/:orgId wrote the session row of a fresh session').toBe(
      false,
    );
  });

  it("control: Better Auth's own get-session DOES slide an aged session (so the aging helper works)", async () => {
    const actor = actors.B.users.owner;
    await setSessionExpiryByUrl(stack.db.ownerUrl, actor.userId, FIVE_DAYS);
    const result = await measure(actor, '/api/auth/get-session');
    recordProbe('P-B3.control-get-session', {
      status: result.statuses[0],
      changed: result.changed,
      expiresBefore: result.before[0]?.expiresAt,
      expiresAfter: result.after[0]?.expiresAt,
      setCookies: result.setCookies[0],
    });
    expect(result.statuses[0]).toBe(200);
    expect(
      result.changed,
      'the control did not slide: the aged-session setup does not trigger a refresh',
    ).toBe(true);
  });

  const agedCases: readonly (readonly [string, () => string, () => Actor])[] = [
    ['GET /api/me', () => '/api/me', () => actors.A.users.member],
    ['GET /api/orgs/:orgId', () => `/api/orgs/${actors.A.orgId}`, () => actors.A.users.admin],
  ];
  for (const [name, path, who] of agedCases) {
    it(`aged session (expiry 5 d ahead, past updateAge): ${name} leaves the row untouched and still authenticates`, async () => {
      const actor = who();
      await setSessionExpiryByUrl(stack.db.ownerUrl, actor.userId, FIVE_DAYS);
      const result = await measure(actor, path(), 2);
      recordProbe('P-B3.aged', {
        route: name,
        changed: result.changed,
        statuses: result.statuses,
        expiresBefore: result.before[0]?.expiresAt,
        expiresAfter: result.after[0]?.expiresAt,
        updatedBefore: result.before[0]?.updatedAt,
        updatedAfter: result.after[0]?.updatedAt,
        ourResponseSetCookies: result.setCookies,
      });
      expect(result.statuses, 'the aged session must still authenticate').toEqual([200, 200]);
      expect(result.setCookies, 'our response must carry no Set-Cookie').toEqual([0, 0]);
      expect(result.changed, `${name} wrote the session row of an aged session`).toBe(false);

      // In-test control on the SAME session: Better Auth's own endpoint slides it, so the aging did trigger a refresh.
      const control = await measure(actor, '/api/auth/get-session');
      expect(control.statuses[0]).toBe(200);
      expect(
        control.changed,
        'control: get-session did not slide this aged session, so the result above proves nothing',
      ).toBe(true);
    });
  }
});

/** A user of their own with TWO sessions (two sign-ins), so "only the presented row goes" can be asserted. */
async function dedicatedUser(next: () => string, joinOrgA: boolean) {
  const address = next();
  const registered = await registerVerified(stack, address, uniqueEmail('expired'));
  const first = await signIn(stack, address, registered.email, registered.password);
  const second = await signIn(stack, address, registered.email, registered.password);
  if (first.status !== 200 || second.status !== 200) throw new Error('sign-in failed in setup');
  const cookie1 = cookieHeader(first);
  const cookie2 = cookieHeader(second);
  const me = await stack.request({ path: '/api/me', headers: { cookie: cookie1 }, from: address });
  const body = parseJson(me) as { user?: { id?: unknown } };
  if (me.status !== 200 || typeof body.user?.id !== 'string') throw new Error('me failed in setup');
  const userId = body.user.id;
  if (joinOrgA) await seedMemberByUrl(stack.db.ownerUrl, actors.A.orgId, userId, 'viewer');
  return { address, cookie1, cookie2, userId };
}

describe('P-B3: an EXPIRED session cookie (Better Auth deletes the dead row: documented exception, pinned)', () => {
  const next = addressBook(24);
  const expiredCases: readonly (readonly [string, () => string, boolean])[] = [
    ['GET /api/me', () => '/api/me', false],
    ['GET /api/orgs/:orgId', () => `/api/orgs/${actors.A.orgId}`, true],
  ];
  for (const [name, path, joinOrgA] of expiredCases) {
    it(`${name}: 401 identical to no cookie, only the presented row is deleted`, async () => {
      const user = await dedicatedUser(next, joinOrgA);
      const everyActor = ROLES.flatMap((role) => [actors.A.users[role], actors.B.users[role]]);
      const actorRowsBefore = await Promise.all(everyActor.map((a) => sessions(a)));
      const userRowsBefore = await readSessionsByUrl(stack.db.ownerUrl, user.userId);
      expect(userRowsBefore, 'setup: two sessions').toHaveLength(2);

      // Expire only the newest row, the one `cookie2` names.
      await setNewestSessionExpiryByUrl(stack.db.ownerUrl, user.userId, ONE_HOUR_AGO);
      const agedRows = await readSessionsByUrl(stack.db.ownerUrl, user.userId);

      const request = (cookie?: string) =>
        stack.request({
          path: path(),
          from: user.address,
          ...(cookie === undefined ? {} : { headers: { cookie } }),
        });
      const none = await request();
      const expired = await request(user.cookie2);
      const rowsAfter = await readSessionsByUrl(stack.db.ownerUrl, user.userId);
      const again = await request(user.cookie2); // the row is gone now: the cookie names nothing
      recordProbe('P-B3.expired', {
        route: name,
        noCookieStatus: none.status,
        expiredStatus: expired.status,
        expiredSetCookies: expired.setCookie.length,
        rowsBefore: userRowsBefore.length,
        rowsAfter: rowsAfter.length,
      });

      expect(none.status).toBe(401);
      expect((parseJson(none) as { error: { code: string } }).error.code).toBe('unauthenticated');
      expect(expired.status).toBe(401);
      expect(expired.setCookie, 'an expired cookie must not get a Set-Cookie').toHaveLength(0);
      expect(
        sameResponse(expired, none).differences,
        'an expired session is distinguishable from no session',
      ).toEqual([]);
      expect(sameResponse(again, none).differences, 'the repeat differs from no cookie').toEqual(
        [],
      );

      // Only the presented row went: the older session is untouched and still authenticates; nobody else's rows moved.
      expect(rowsAfter, 'exactly one row (the presented one) may be deleted').toHaveLength(1);
      expect(rowsAfter[0], "the user's other session row changed").toEqual(agedRows[0]);
      const stillThere = await request(user.cookie1);
      expect(stillThere.status, 'the other session must still authenticate').toBe(200);
      expect(
        await readSessionsByUrl(stack.db.ownerUrl, user.userId),
        'a request with the other cookie changed the remaining row',
      ).toEqual(rowsAfter);
      const actorRowsAfter = await Promise.all(everyActor.map((a) => sessions(a)));
      expect(actorRowsAfter, "another user's session row changed").toEqual(actorRowsBefore);
    });
  }
});
