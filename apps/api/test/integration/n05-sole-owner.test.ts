import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  activeOwnerCountByUrl,
  readMembershipsByUrl,
  snapshotByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import {
  openOrgFactory,
  provisionActor,
  provisionOrg,
  provisionTarget,
} from '../support/actors.js';
import type { OrgFactory } from '../support/actors.js';
import { leaveOrg, outcomeOf, patchRole, removeMember } from '../support/members-http.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * N05, sole owner (spec §8 N05). PROPOSED AMENDMENT A38: the spec says "sole owner: demote, remove, leave -> 409". Over
 * HTTP only LEAVE reaches 409 `last_owner`. Self-demote and self-remove stop earlier at R0 (403 `forbidden`), and an admin
 * acting on the owner stops at R2/R3 (403 `forbidden`). This file asserts the order the rules really give, and that a
 * refusal changes nothing (md5 of the whole `memberships` and `audit_events` tables).
 */
let stack: Stack;
let factory: OrgFactory;
const next = addressBook(37);
const TABLES = ['memberships', 'audit_events'];

beforeAll(async () => {
  stack = await openStack();
  factory = openOrgFactory(stack);
});
afterAll(async () => {
  await factory.close();
  await stack.close();
});

describe('N05: the sole owner', () => {
  it('leave -> 409 last_owner, nothing written, the cookie still works, the org still has one owner', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n05-leave');
    const before = await snapshotByUrl(stack.db.ownerUrl, TABLES);
    const res = await leaveOrg(stack, org.owner, org.orgId);
    expect(outcomeOf(res)).toBe('409 last_owner');
    expect(await snapshotByUrl(stack.db.ownerUrl, TABLES)).toEqual(before);
    expect(await activeOwnerCountByUrl(stack.db.ownerUrl, org.orgId)).toBe(1);
    const me = await stack.request({
      path: '/api/me',
      headers: { cookie: org.owner.cookie },
      from: org.owner.address,
    });
    expect(me.status).toBe(200);
    const still = await stack.request({
      path: `/api/orgs/${org.orgId}`,
      headers: { cookie: org.owner.cookie },
      from: org.owner.address,
    });
    expect(still.status).toBe(200);
  });

  it('self demote and self remove -> 403 forbidden (R0 comes before the last-owner rule), nothing written', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n05-self');
    const before = await snapshotByUrl(stack.db.ownerUrl, TABLES);
    expect(outcomeOf(await patchRole(stack, org.owner, org.orgId, org.owner.userId, 'admin'))).toBe(
      '403 forbidden',
    );
    expect(outcomeOf(await removeMember(stack, org.owner, org.orgId, org.owner.userId))).toBe(
      '403 forbidden',
    );
    expect(await snapshotByUrl(stack.db.ownerUrl, TABLES)).toEqual(before);
  });

  it('an admin acting on the sole owner -> 403 forbidden for demote and remove, nothing written', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n05-admin');
    const admin = await provisionActor(stack, org, 'admin', next());
    const before = await snapshotByUrl(stack.db.ownerUrl, TABLES);
    expect(outcomeOf(await patchRole(stack, admin, org.orgId, org.owner.userId, 'member'))).toBe(
      '403 forbidden',
    );
    expect(outcomeOf(await removeMember(stack, admin, org.orgId, org.owner.userId))).toBe(
      '403 forbidden',
    );
    expect(await snapshotByUrl(stack.db.ownerUrl, TABLES)).toEqual(before);
  });

  it('with a second owner the first may leave (200); the remaining one may not (409)', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n05-two');
    const second = await provisionActor(stack, org, 'owner', next());
    expect(await activeOwnerCountByUrl(stack.db.ownerUrl, org.orgId)).toBe(2);
    const first = await leaveOrg(stack, org.owner, org.orgId);
    expect(outcomeOf(first)).toBe('200 -');
    expect(await activeOwnerCountByUrl(stack.db.ownerUrl, org.orgId)).toBe(1);
    expect(outcomeOf(await leaveOrg(stack, second, org.orgId))).toBe('409 last_owner');
    expect(await activeOwnerCountByUrl(stack.db.ownerUrl, org.orgId)).toBe(1);
  });

  it('a soft-removed owner does not count: after the other owner is removed, the last one cannot leave', async () => {
    const org = await provisionOrg(stack, factory, next(), 'n05-removed');
    const other = await provisionTarget(stack, org, 'owner', 'n05-other');
    expect(outcomeOf(await removeMember(stack, org.owner, org.orgId, other.userId))).toBe('200 -');
    const rows = await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, other.userId);
    expect(rows[0]?.removedAt).not.toBeNull();
    expect(await activeOwnerCountByUrl(stack.db.ownerUrl, org.orgId)).toBe(1);
    expect(outcomeOf(await leaveOrg(stack, org.owner, org.orgId))).toBe('409 last_owner');
  });
});
