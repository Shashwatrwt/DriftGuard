import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { signIn, addressBook, cookieHeader, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';
import { exactError, postOrg, signedInUser } from '../support/users.js';

/**
 * N16, org-creation part (T16, spec §5.3): 5 creations per user per rolling hour, key = user id (never the address
 * or the session), and EVERY attempt that reaches the handler counts, including 400 and 409, because the 409 is a
 * slug-existence oracle. Real stack, real clock (the injected-clock twins are route-guards and rate-limit unit
 * tests). Each test uses its own users, and no test sends a user's quota to another test.
 */
const next = addressBook(26);
let stack: Stack;
beforeAll(async () => {
  stack = await openStack();
});
afterAll(async () => {
  await stack.close();
});

const slugOf = (): string => `n16-${randomBytes(6).toString('hex')}`;
const fresh = (): { slug: string; name: string } => ({ slug: slugOf(), name: 'Limiter test org' });

describe('N16: POST /api/orgs is limited to 5 per user per hour', () => {
  it('5 x 201, then 429 with Retry-After inside the window, the byte-exact rate_limited body, and nothing written by the 429', async () => {
    const user = await signedInUser(stack, next());
    for (let i = 0; i < 5; i += 1) {
      expect((await postOrg(stack, user, fresh())).status, `creation ${String(i + 1)}`).toBe(201);
    }
    const orgsBefore = await stack.count('orgs');
    const auditBefore = await stack.count('audit_events');
    const res = await postOrg(stack, user, fresh());
    expect(res.status).toBe(429);
    const retry = Number(res.headers['retry-after']);
    expect(Number.isInteger(retry), 'Retry-After is whole seconds').toBe(true);
    expect(retry).toBeGreaterThanOrEqual(3500);
    expect(retry).toBeLessThanOrEqual(3600);
    expect(res.text).toBe(exactError('rate_limited', res));
    expect(res.headers['x-retry-after'], "Better Auth's header name is not ours").toBeUndefined();
    expect(await stack.count('orgs')).toBe(orgsBefore);
    expect(await stack.count('audit_events')).toBe(auditBefore);
  });

  it('the key is the USER: another address and another session do not help, another user is unaffected', async () => {
    const user = await signedInUser(stack, next());
    for (let i = 0; i < 5; i += 1) await postOrg(stack, user, fresh());
    expect((await postOrg(stack, user, fresh())).status, 'exhausted').toBe(429);

    // Same user and session from a different address.
    expect((await postOrg(stack, user, fresh(), { from: next() })).status, 'other address').toBe(
      429,
    );

    // Same user, a NEW session (second sign-in): still the same user id.
    const again = await signIn(stack, next(), user.email, user.password);
    expect(again.status).toBe(200);
    const secondCookie = cookieHeader(again);
    expect(secondCookie).not.toBe(user.cookie);
    expect(
      (await postOrg(stack, user, fresh(), { cookie: secondCookie })).status,
      'other session',
    ).toBe(429);

    // Another user from the EXHAUSTED user's address: not limited (not an IP limiter).
    const other = await signedInUser(stack, next());
    expect(
      (await postOrg(stack, other, fresh(), { from: user.address })).status,
      'other user, same address',
    ).toBe(201);
  });

  it('failed attempts count: five 409s, then a valid unique slug is 429 (the slug oracle is limited)', async () => {
    const owner = await signedInUser(stack, next());
    const taken = slugOf();
    expect((await postOrg(stack, owner, { slug: taken, name: 'Holder' })).status).toBe(201);
    const prober = await signedInUser(stack, next());
    for (let i = 0; i < 5; i += 1) {
      expect(
        (await postOrg(stack, prober, { slug: taken, name: 'Probe' })).status,
        `probe ${String(i + 1)}`,
      ).toBe(409);
    }
    const res = await postOrg(stack, prober, fresh());
    expect(res.status).toBe(429);
    expect(res.text).toBe(exactError('rate_limited', res));
    // And a sixth probe of the same slug learns nothing more: 429, not 409.
    expect((await postOrg(stack, prober, { slug: taken, name: 'Probe' })).status).toBe(429);
  });

  it('failed attempts count: five 400s, then a valid request is 429', async () => {
    const user = await signedInUser(stack, next());
    for (let i = 0; i < 5; i += 1) {
      expect(
        (await postOrg(stack, user, { slug: slugOf(), name: 'x', orgId: 'nope' })).status,
      ).toBe(400);
    }
    expect((await postOrg(stack, user, fresh())).status).toBe(429);
  });

  it('check and charge are one synchronous step: a burst of 8 concurrent requests gives exactly 5 x 201 and 3 x 429', async () => {
    const user = await signedInUser(stack, next());
    const before = await stack.count('orgs');
    const results = await Promise.all(
      Array.from({ length: 8 }, () => postOrg(stack, user, fresh())),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses).toEqual([201, 201, 201, 201, 201, 429, 429, 429]);
    expect((await stack.count('orgs')) - before, 'exactly the five accepted creations').toBe(5);
  });
});
