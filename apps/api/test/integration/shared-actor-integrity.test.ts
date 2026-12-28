import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  freshId,
  removeMembershipByUrl,
  setRoleByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import { postOrg } from '../support/users.js';
import { assertSharedActorsIntact, openActors } from '../support/actors.js';
import type { Actors } from '../support/actors.js';
import { perform } from '../support/route-cases.js';
import { openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * Amendment 1, layers 2 and 3 against a real database. Layer 1's unit controls are in
 * `unit/fixture-consumption-guard.test.ts`. This file DAMAGES its own shared actors on purpose (own stack, own database),
 * so it must never share actors with another file.
 */
let stack: Stack;
let actors: Actors;

beforeAll(async () => {
  stack = await openStack();
  actors = await openActors(stack, 42);
});
afterAll(async () => {
  await actors.close();
  await stack.close();
});

describe('assertSharedActorsIntact', () => {
  it('passes on untouched actors (so the failures below are not a broken check)', async () => {
    await assertSharedActorsIntact(stack, actors);
  });

  it('scope control: a shared actor creating a NEW org (a legitimate generated write) adds a membership elsewhere and is not a consumption', async () => {
    const created = await postOrg(stack, actors.A.users.owner, {
      slug: `integrity-${freshId().slice(-12)}`,
      name: 'Created by a shared actor',
    });
    expect(created.status).toBe(201);
    await assertSharedActorsIntact(stack, actors);
  });

  it('negative control 1:a shared member whose role was changed behind the API is reported', async () => {
    await setRoleByUrl(stack.db.ownerUrl, actors.B.orgId, actors.B.users.member.userId, 'viewer');
    await expect(assertSharedActorsIntact(stack, actors)).rejects.toThrow(
      /a shared actor was consumed or changed: .*role or active state changed/,
    );
    await setRoleByUrl(stack.db.ownerUrl, actors.B.orgId, actors.B.users.member.userId, 'member');
  });

  it('negative control 2: a soft-removed shared member is reported', async () => {
    await removeMembershipByUrl(stack.db.ownerUrl, actors.A.orgId, actors.A.users.admin.userId);
    await expect(assertSharedActorsIntact(stack, actors)).rejects.toThrow(
      /role or active state changed|md5 of the shared actors membership rows changed/,
    );
  });
});

describe('end to end: perform() refuses to let the fixture viewer be consumed', () => {
  it('the owner PATCHing the shared fixture member succeeds at the API, and perform() throws at the call site', async () => {
    const attempt = perform(
      stack,
      {
        method: 'PATCH',
        path: `/api/orgs/${actors.B.orgId}/members/${actors.B.fixtures.member}`,
        body: { role: 'member' },
      },
      actors.B.users.owner,
    );
    await expect(attempt).rejects.toThrow(
      /fixture member consumed: PATCH \/api\/orgs\/:id\/members\/:id answered 200/,
    );
  });

  it('the same request with the other org owner (a non-member there) is a 404 and does not throw', async () => {
    const res = await perform(
      stack,
      {
        method: 'PATCH',
        path: `/api/orgs/${actors.B.orgId}/members/${actors.B.fixtures.member}`,
        body: { role: 'member' },
      },
      actors.A.users.owner,
    );
    expect(res.status).toBe(404);
  });
});
