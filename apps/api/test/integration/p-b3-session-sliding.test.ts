import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  readSessionsByUrl,
  setSessionExpiryByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { openActors } from '../support/actors.js';
import type { Actor, Actors } from '../support/actors.js';
import { recordProbe } from '../support/probe-log.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * Probe P-B3 (spec I5, amendment A4): does `resolvePrincipal` (Better Auth `getSession`) write `auth_sessions` when it
 * runs for one of OUR GET routes? A fresh session and a session aged past `updateAge` (1 d) are measured by owner-role
 * SQL on the row (expiry and update time only; never the token). The positive control is Better Auth's own
 * `GET /api/auth/get-session`, which the spec says slides the expiry: if it does NOT slide an aged session here, the
 * aging helper is wrong and nothing below means anything.
 */
const FIVE_DAYS = 5 * 24 * 3600;
let stack: Stack;
let actors: Actors;

beforeAll(async () => {
  stack = await openStack();
  actors = await openActors(stack, 23);
});
afterAll(async () => {
  await actors.close();
  await stack.close();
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

  for (const [name, path] of [
    ['GET /api/me', () => '/api/me'],
    ['GET /api/orgs/:orgId', () => `/api/orgs/${actors.A.orgId}`],
  ] as const) {
    it(`aged session (expiry 5 d ahead, past updateAge): ${name} — measured and recorded`, async () => {
      const actor = name === 'GET /api/me' ? actors.A.users.member : actors.A.users.admin;
      await setSessionExpiryByUrl(stack.db.ownerUrl, actor.userId, FIVE_DAYS);
      const result = await measure(actor, path());
      expect(result.statuses[0], 'the aged session must still authenticate').toBe(200);
      recordProbe('P-B3.aged', {
        route: name,
        changed: result.changed,
        expiresBefore: result.before[0]?.expiresAt,
        expiresAfter: result.after[0]?.expiresAt,
        updatedBefore: result.before[0]?.updatedAt,
        updatedAfter: result.after[0]?.updatedAt,
        ourResponseSetCookies: result.setCookies[0],
      });
    });
  }
});
