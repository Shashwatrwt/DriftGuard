import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  readSessionCreatedAtByUrl,
  sessionDigestsWithoutCreatedAtByUrl,
  setOnlySessionCreatedAtByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { openOrgFactory, provisionActor, provisionOrg, secondSession } from '../support/actors.js';
import type { OrgFactory } from '../support/actors.js';
import {
  AGE_TOLERANCE_SECONDS,
  assertSessionAges,
  provisionAgedActor,
  provisionStaleAndFreshCookies,
  STALE_SECONDS,
} from '../support/aging.js';
import { addressBook, openStack, registerVerified, signIn } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * Harness correctness for session aging (amendment 3). N04/N07 credit a refusal to the age of a session, so the age must
 * be proven to be what the helper says, on a user whose sessions the test controls completely, and nothing else about the
 * session may move. Disposable actors only (exactly one session row); a shared actor's session is never aged.
 */
let stack: Stack;
let factory: OrgFactory;
let orgId: string;
const next = addressBook(32);

beforeAll(async () => {
  stack = await openStack();
  factory = openOrgFactory(stack);
  ({ orgId } = await provisionOrg(stack, factory, next()));
});
afterAll(async () => {
  await factory.close();
  await stack.close();
});

describe('session aging harness', () => {
  it('a new disposable actor has exactly one session row (provisioning, not the helper, guarantees it)', async () => {
    const actor = await provisionActor(stack, { orgId }, 'viewer', next());
    const dates = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    expect(dates).toHaveLength(1);
    await assertSessionAges(stack, actor.userId, [0]);
  });

  it('ageing moves created_at by the requested amount and moves nothing else of the session', async () => {
    const actor = await provisionActor(stack, { orgId }, 'viewer', next());
    const beforeDigest = await sessionDigestsWithoutCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    const [beforeDate] = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    await setOnlySessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId, STALE_SECONDS);
    const afterDigest = await sessionDigestsWithoutCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    const [afterDate] = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    expect(afterDigest, 'something other than created_at changed').toEqual(beforeDigest);
    expect(beforeDate).toBeDefined();
    expect(afterDate).toBeDefined();
    if (beforeDate === undefined || afterDate === undefined) return;
    const moved = (beforeDate.getTime() - afterDate.getTime()) / 1000;
    expect(Math.abs(moved - STALE_SECONDS)).toBeLessThanOrEqual(AGE_TOLERANCE_SECONDS);
    await assertSessionAges(stack, actor.userId, [STALE_SECONDS]);
  });

  it('control: the age assertion can fail (a fresh session is not "stale")', async () => {
    const actor = await provisionActor(stack, { orgId }, 'viewer', next());
    await expect(assertSessionAges(stack, actor.userId, [STALE_SECONDS])).rejects.toThrow(
      /session ages: expected about/,
    );
    await expect(assertSessionAges(stack, actor.userId, [0, 0])).rejects.toThrow(/observed/);
  });

  it('an aged session is still a valid session: GET /api/me answers 200 (a later refusal is not a dead cookie)', async () => {
    const actor = await provisionAgedActor(stack, { orgId }, 'member', next(), STALE_SECONDS);
    const me = await stack.request({
      path: '/api/me',
      headers: { cookie: actor.cookie },
      from: actor.address,
    });
    expect(me.status).toBe(200);
  });

  it('a second sign-in after ageing gives [stale, fresh]; the first cookie keeps its age', async () => {
    const { actor, staleCookie, freshCookie, freshAddress } = await provisionStaleAndFreshCookies(
      stack,
      { orgId },
      'owner',
      next,
    );
    const dates = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    expect(dates).toHaveLength(2);
    expect(staleCookie).not.toBe(freshCookie);
    for (const [cookie, from] of [
      [staleCookie, actor.address],
      [freshCookie, freshAddress],
    ] as const) {
      const me = await stack.request({ path: '/api/me', headers: { cookie }, from });
      expect(me.status).toBe(200);
    }
    await assertSessionAges(stack, actor.userId, [STALE_SECONDS, 0]);
  });

  it('the helper refuses a user with two sessions and changes nothing (it never guesses which row to age)', async () => {
    const actor = await provisionActor(stack, { orgId }, 'viewer', next());
    await secondSession(stack, actor, next());
    const beforeDates = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    expect(beforeDates).toHaveLength(2);
    await expect(
      setOnlySessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId, STALE_SECONDS),
    ).rejects.toThrow(/exactly one session, found 2/);
    const afterDates = await readSessionCreatedAtByUrl(stack.db.ownerUrl, actor.userId);
    expect(afterDates.map((d) => d.getTime())).toEqual(beforeDates.map((d) => d.getTime()));
  });

  it('the helper refuses a user with no session', async () => {
    const registered = await registerVerified(stack, next());
    const login = await signIn(stack, next(), registered.email, registered.password);
    expect(login.status).toBe(200);
    // an unknown user id: zero rows, so the single UPDATE matches nothing
    await expect(
      setOnlySessionCreatedAtByUrl(stack.db.ownerUrl, '00000000-0000-4000-8000-000000000000', 60),
    ).rejects.toThrow(/exactly one session, found 0/);
  });
});
