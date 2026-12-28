import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import {
  auditActionCountsByUrl,
  holdOrgLockByUrl,
  readMembershipsByUrl,
} from '../../../../packages/db/test/harness/owner-url.js';
import {
  openOrgFactory,
  provisionActor,
  provisionOrg,
  provisionTarget,
} from '../support/actors.js';
import type { OrgFactory } from '../support/actors.js';
import { parseJson } from '../support/http.js';
import {
  errorCodeOf,
  leaveOrg,
  outcomeOf,
  patchRole,
  removeMember,
} from '../support/members-http.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';

/**
 * Error envelopes that only a live database can produce, plus the DELETE-body caveat.
 *
 * org_busy: another connection holds the org row lock (what a concurrent member change holds). The request waits for the
 * DEFAULT lock_timeout (3000 ms; the stack has no option for it and none was added to `src`) and answers 503. TIMING-BASED
 * and labelled as such: the lower bound is 2.5 s (the wait really happened), there is no upper bound beyond the test timeout.
 * Not measured: behaviour under real load, and there is no Retry-After (a decision of M2c-2: the API never retries).
 */
let stack: Stack;
let factory: OrgFactory;
const next = addressBook(41);

beforeAll(async () => {
  stack = await openStack();
  factory = openOrgFactory(stack);
});
afterAll(async () => {
  await factory.close();
  await stack.close();
});

describe('org_busy (503) while the org lock is held elsewhere', () => {
  it('PATCH waits for the lock, answers 503 org_busy with the fixed envelope, changes nothing, and works after release', async () => {
    const org = await provisionOrg(stack, factory, next(), 'err-busy');
    const target = await provisionTarget(stack, org, 'viewer', 'err-busy');
    const auditBefore = await auditActionCountsByUrl(stack.db.ownerUrl);
    const started = Date.now();
    const res = await holdOrgLockByUrl(stack.db.ownerUrl, org.orgId, () =>
      patchRole(stack, org.owner, org.orgId, target.userId, 'member'),
    );
    const waited = Date.now() - started;
    expect(outcomeOf(res)).toBe('503 org_busy');
    expect(waited, 'the request did not wait for the lock').toBeGreaterThanOrEqual(2500);
    expect(Object.keys((parseJson(res) as { error: object }).error).sort()).toEqual([
      'code',
      'requestId',
    ]);
    expect(res.headers['retry-after']).toBeUndefined();
    const rows = await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, target.userId);
    expect(rows[0]?.role).toBe('viewer');
    expect(await auditActionCountsByUrl(stack.db.ownerUrl)).toEqual(auditBefore);
    expect(outcomeOf(await patchRole(stack, org.owner, org.orgId, target.userId, 'member'))).toBe(
      '200 -',
    );
  }, 30_000);

  it('DELETE and POST /leave give the same 503 with the lock held', async () => {
    const org = await provisionOrg(stack, factory, next(), 'err-busy2');
    const target = await provisionTarget(stack, org, 'viewer', 'err-busy2');
    const second = await provisionActor(stack, org, 'owner', next());
    const [del, leave] = await holdOrgLockByUrl(stack.db.ownerUrl, org.orgId, () =>
      Promise.all([
        removeMember(stack, org.owner, org.orgId, target.userId),
        leaveOrg(stack, second, org.orgId),
      ]),
    );
    expect(outcomeOf(del)).toBe('503 org_busy');
    expect(outcomeOf(leave)).toBe('503 org_busy');
    const rows = await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, target.userId);
    expect(rows[0]?.removedAt).toBeNull();
  }, 30_000);

  it('a GET (the list) is not blocked by the lock: it takes no org row lock', async () => {
    const org = await provisionOrg(stack, factory, next(), 'err-get');
    const res = await holdOrgLockByUrl(stack.db.ownerUrl, org.orgId, () =>
      stack.request({
        path: `/api/orgs/${org.orgId}/members`,
        headers: { cookie: org.owner.cookie },
        from: org.owner.address,
      }),
    );
    expect(res.status).toBe(200);
  }, 30_000);
});

describe('DELETE carries a JSON body (the CSRF guard requires a JSON content type on every non-safe method)', () => {
  const send = async (
    org: { orgId: string; owner: { cookie: string; address: string } },
    userId: string,
    options: { contentType?: string; body?: string },
  ) =>
    stack.request({
      method: 'DELETE',
      path: `/api/orgs/${org.orgId}/members/${userId}`,
      headers: {
        cookie: org.owner.cookie,
        origin: stack.origin,
        ...(options.contentType === undefined ? {} : { 'content-type': options.contentType }),
      },
      ...(options.body === undefined ? {} : { body: options.body }),
      from: org.owner.address,
    });

  it('no body 400 invalid_body; text/plain 403 (CSRF guard); array 400; {} 200', async () => {
    const org = await provisionOrg(stack, factory, next(), 'err-del');
    const target = await provisionTarget(stack, org, 'viewer', 'err-del');
    const noBody = await send(org, target.userId, { contentType: 'application/json' });
    expect(noBody.status).toBe(400);
    expect(errorCodeOf(noBody)).toBe('invalid_body');
    const plain = await send(org, target.userId, { contentType: 'text/plain', body: '{}' });
    expect(plain.status).toBe(403);
    const array = await send(org, target.userId, { contentType: 'application/json', body: '[]' });
    expect(array.status).toBe(400);
    expect(errorCodeOf(array)).toBe('invalid_body');
    expect(
      (await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, target.userId))[0]?.removedAt,
    ).toBeNull();
    const ok = await send(org, target.userId, { contentType: 'application/json', body: '{}' });
    expect(ok.status).toBe(200);
    expect(
      (await readMembershipsByUrl(stack.db.ownerUrl, org.orgId, target.userId))[0]?.removedAt,
    ).not.toBeNull();
  });
});
