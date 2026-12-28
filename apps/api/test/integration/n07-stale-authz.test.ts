import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { openOrgFactory, provisionActor, provisionOrg, secondSession } from '../support/actors.js';
import type { OrgFactory } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import {
  leaveOrg,
  listMembers,
  outcomeOf,
  patchRole,
  removeMember,
} from '../support/members-http.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N07, stale authorisation (spec §8 N07): a cookie outlives a membership change, and the next request must be judged on
 * the membership as it is NOW (the role is read per request, never from the session). A removed user's cookie is a valid
 * login that no longer opens the org; the org answers exactly as for an unknown org. A removal does not revoke other
 * sessions (proposed for M6); that is stated here, not hidden: `GET /api/me` stays 200.
 */
let stack: Stack;
let factory: OrgFactory;
const next = addressBook(40);

beforeAll(async () => {
  stack = await openStack();
  factory = openOrgFactory(stack);
});
afterAll(async () => {
  await factory.close();
  await stack.close();
});

describe('N07: removed member', () => {
  it('the same cookie: org read 404, write 404 (as an unknown org), /api/me still 200, a fresh sign-in still no org', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n07-removed');
    const admin = await provisionActor(stack, org, 'admin', next());
    expect(outcomeOf(await patchRole(stack, admin, org.orgId, org.owner.userId, 'admin'))).toBe(
      '403 forbidden',
    ); // control: the admin acts on the org before the removal (and is refused for the right reason)
    expect((await listMembers(stack, admin, org.orgId)).status).toBe(200);

    expect(outcomeOf(await removeMember(stack, org.owner, org.orgId, admin.userId))).toBe('200 -');

    const read = await listMembers(stack, admin, org.orgId);
    expect(read.status).toBe(404);
    const write = await patchRole(stack, admin, org.orgId, org.owner.userId, 'admin');
    expect(write.status).toBe(404);
    const unknown = await listMembers(stack, admin, '00000000-0000-4000-8000-0000000000bb');
    expect(parseJson(read)).toMatchObject({ error: { code: 'not_found' } });
    expect(Object.keys((parseJson(read) as { error: object }).error).sort()).toEqual(
      Object.keys((parseJson(unknown) as { error: object }).error).sort(),
    );
    const me = await stack.request({
      path: '/api/me',
      headers: { cookie: admin.cookie },
      from: admin.address,
    });
    expect(me.status).toBe(200);

    const again = await secondSession(stack, admin, next());
    const meAgain = await stack.request({
      path: '/api/me',
      headers: { cookie: again.cookie },
      from: again.address,
    });
    expect(meAgain.status).toBe(200);
    expect((await listMembers(stack, again, org.orgId)).status).toBe(404);
  });

  it('retried DELETE and POST /leave after the removal answer 404 (no silent success: A35)', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n07-retry');
    const admin = await provisionActor(stack, org, 'admin', next());
    expect(outcomeOf(await removeMember(stack, org.owner, org.orgId, admin.userId))).toBe('200 -');
    expect(outcomeOf(await removeMember(stack, org.owner, org.orgId, admin.userId))).toBe(
      '404 not_found',
    );
    expect(outcomeOf(await leaveOrg(stack, admin, org.orgId))).toBe('404 not_found');
  });
});

describe('N07: demoted member', () => {
  it('admin demoted to viewer: the next write is 403, the next read is 200 (role read per request)', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n07-demoted');
    const admin = await provisionActor(stack, org, 'admin', next());
    const peer = await provisionActor(stack, org, 'viewer', next());
    // control: as an admin they may change a viewer
    expect(outcomeOf(await patchRole(stack, admin, org.orgId, peer.userId, 'member'))).toBe(
      '200 -',
    );
    expect(outcomeOf(await patchRole(stack, org.owner, org.orgId, admin.userId, 'viewer'))).toBe(
      '200 -',
    );
    expect(outcomeOf(await patchRole(stack, admin, org.orgId, peer.userId, 'viewer'))).toBe(
      '403 forbidden',
    );
    expect((await listMembers(stack, admin, org.orgId)).status).toBe(200);
  });

  it('a demoted owner (now admin) can no longer act on the other owner, with the same cookie', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n07-owner');
    const second = await provisionActor(stack, org, 'owner', next());
    expect(outcomeOf(await patchRole(stack, org.owner, org.orgId, second.userId, 'admin'))).toBe(
      '200 -',
    );
    expect(outcomeOf(await removeMember(stack, second, org.orgId, org.owner.userId))).toBe(
      '403 forbidden',
    );
  });
});
