import type { Principal } from '@driftguard/core';
import {
  ConflictError,
  ForbiddenError,
  FreshSessionRequiredError,
  LastOwnerError,
  NotFoundError,
  OrgBusyError,
} from '@driftguard/db';
import type { MemberContext, MemberRepos } from '@driftguard/db';
import { afterEach, describe, expect, it } from 'vitest';

import type { ApiDatabase, RouteDef } from '../../src/http/define-route.js';
import {
  memberLeave,
  memberList,
  memberRemove,
  memberRoleChange,
} from '../../src/routes/members.js';
import { parseJson } from '../support/http.js';
import type { HttpResult } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/**
 * The four member routes in isolation (stub database, Docker-free): declarations, strict bodies, what the handler passes to
 * the repository (the PATH user id and the PRINCIPAL's session date, unchanged), the exact answers, and the error mapping.
 * Behaviour over the real database is N01, N03-N07 and the list suite.
 */
const ORG_ID = '0190aaaa-0000-7000-8000-000000000001';
const OTHER_ORG = '0190aaaa-0000-7000-8000-000000000002';
const TARGET = '0190dddd-0000-7000-8000-000000000003';
const ACTOR = '0190dddd-0000-7000-8000-000000000004';
/** A distinctive instant: a handler that passes `new Date()` or a copy of another date cannot match it. */
const SESSION_CREATED = new Date('2026-12-01T10:20:30.456Z');
const principal: Principal = {
  kind: 'user',
  userId: ACTOR,
  sessionId: 'session-1',
  emailVerified: true,
  sessionCreatedAt: SESSION_CREATED,
};

let app: StubApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Calls {
  input?: unknown;
  list: number;
  changeRole: unknown[];
  remove: unknown[];
  leave: unknown[][];
}

type Overrides = Partial<{
  list: () => Promise<unknown>;
  changeRole: (input: unknown) => Promise<unknown>;
  remove: (input: unknown) => Promise<unknown>;
  leave: (...args: unknown[]) => Promise<unknown>;
}>;

async function open(
  route: RouteDef,
  overrides: Overrides = {},
  role: MemberContext['role'] = 'owner',
): Promise<{ app: StubApp; calls: Calls }> {
  const calls: Calls = { list: 0, changeRole: [], remove: [], leave: [] };
  const members = {
    list: () => {
      calls.list += 1;
      return (overrides.list ?? (() => Promise.resolve([])))();
    },
    changeRole: (input: unknown) => {
      calls.changeRole.push(input);
      return (
        overrides.changeRole ??
        (() => Promise.resolve({ member: { userId: TARGET, role: 'member' }, changed: true }))
      )(input);
    },
    remove: (input: unknown) => {
      calls.remove.push(input);
      return (
        overrides.remove ?? (() => Promise.resolve({ member: { userId: TARGET, role: 'viewer' } }))
      )(input);
    },
    leave: (...args: unknown[]) => {
      calls.leave.push(args);
      return (
        overrides.leave ?? (() => Promise.resolve({ member: { userId: ACTOR, role: 'member' } }))
      )(...args);
    },
  };
  const db: ApiDatabase = {
    withMember: (input, fn) => {
      calls.input = input;
      return fn({ members } as unknown as MemberRepos, {
        role,
        actor: `user:${ACTOR}`,
        userId: ACTOR,
      });
    },
    createOrgWithOwner: () => Promise.reject(new Error('not expected')),
  };
  app = await openStubApp({
    routes: [route],
    db,
    resolvePrincipal: () => Promise.resolve(principal),
  });
  return { app, calls };
}

const send = (
  opened: StubApp,
  method: string,
  path: string,
  body?: unknown,
  headers: Record<string, string> = {},
): Promise<HttpResult> =>
  opened.server.request({
    method,
    path,
    headers: { ...JSON_HEADERS, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
const exact = (code: string, res: HttpResult): string =>
  JSON.stringify({ error: { code, requestId: res.headers['x-request-id'] } });

describe('the declarations (a literal table, written from the spec)', () => {
  it.each([
    [memberList, 'GET', '/api/orgs/:orgId/members', 'member:read', undefined, {}, false],
    [
      memberRoleChange,
      'PATCH',
      '/api/orgs/:orgId/members/:userId',
      'member:role_change',
      'member.role_changed',
      { userId: 'member' },
      true,
    ],
    [
      memberRemove,
      'DELETE',
      '/api/orgs/:orgId/members/:userId',
      'member:remove',
      'member.removed',
      { userId: 'member' },
      true,
    ],
    [memberLeave, 'POST', '/api/orgs/:orgId/leave', 'member:leave', 'member.left', {}, true],
  ])('%#: %s %s', (route, method, path, action, audit, params, hasBody) => {
    expect(route).toMatchObject({ method, path, scope: 'org', action, hasBody });
    expect(route.audit).toBe(audit);
    expect(route.params).toEqual(params);
  });
});

describe('strict bodies: an unknown key anywhere is 400 invalid_body and the repository is not called', () => {
  it.each([
    ['empty object', {}],
    ['role not in the enum', { role: 'superuser' }],
    ['role is a number', { role: 1 }],
    ['role is an object', { role: { name: 'admin' } }],
    ['userId in the body', { role: 'admin', userId: TARGET }],
    ['orgId in the body', { role: 'admin', orgId: OTHER_ORG }],
    ['org_id in the body', { role: 'admin', org_id: OTHER_ORG }],
    ['an arbitrary key', { role: 'admin', extra: true }],
    ['an array', []],
  ])('PATCH: %s', async (_name, body) => {
    const { app: opened, calls } = await open(memberRoleChange);
    const res = await send(opened, 'PATCH', `/api/orgs/${ORG_ID}/members/${TARGET}`, body);
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(calls.changeRole).toEqual([]);
  });

  it.each([
    ['a key', { a: 1 }],
    ['sessionCreatedAt', { sessionCreatedAt: '2026-01-01T00:00:00Z' }],
    ['userId', { userId: TARGET }],
    ['orgId', { orgId: OTHER_ORG }],
    ['an array', []],
  ])('DELETE and POST leave accept only {}: %s', async (_name, body) => {
    const del = await open(memberRemove);
    const refused = await send(del.app, 'DELETE', `/api/orgs/${ORG_ID}/members/${TARGET}`, body);
    expect(refused.status).toBe(400);
    expect(refused.text).toBe(exact('invalid_body', refused));
    expect(del.calls.remove).toEqual([]);
    await del.app.close();

    const leave = await open(memberLeave);
    const left = await send(leave.app, 'POST', `/api/orgs/${ORG_ID}/leave`, body);
    expect(left.status).toBe(400);
    expect(left.text).toBe(exact('invalid_body', left));
    expect(leave.calls.leave).toEqual([]);
  });
});

describe('what the handler passes to the repository', () => {
  it('PATCH: the user id from the PATH, the role from the body, and the principal sessionCreatedAt as the very same instant', async () => {
    const { app: opened, calls } = await open(memberRoleChange);
    const res = await send(opened, 'PATCH', `/api/orgs/${ORG_ID}/members/${TARGET}`, {
      role: 'admin',
    });
    expect(res.status).toBe(200);
    expect(calls.changeRole).toHaveLength(1);
    const input = calls.changeRole[0] as { userId: string; role: string; sessionCreatedAt: Date };
    expect(Object.keys(input).sort()).toEqual(['role', 'sessionCreatedAt', 'userId']);
    expect(input.userId).toBe(TARGET);
    expect(input.role).toBe('admin');
    expect(input.sessionCreatedAt.getTime()).toBe(SESSION_CREATED.getTime());
    expect(calls.input).toEqual({ userId: ACTOR, orgId: ORG_ID, action: 'member:role_change' });
  });

  it('DELETE: the user id from the PATH and the principal sessionCreatedAt, nothing else', async () => {
    const { app: opened, calls } = await open(memberRemove);
    const res = await send(opened, 'DELETE', `/api/orgs/${ORG_ID}/members/${TARGET}`, {});
    expect(res.status).toBe(200);
    const input = calls.remove[0] as { userId: string; sessionCreatedAt: Date };
    expect(Object.keys(input).sort()).toEqual(['sessionCreatedAt', 'userId']);
    expect(input.userId).toBe(TARGET);
    expect(input.sessionCreatedAt.getTime()).toBe(SESSION_CREATED.getTime());
    expect(calls.input).toEqual({ userId: ACTOR, orgId: ORG_ID, action: 'member:remove' });
  });

  it('POST leave: the repository is called with no argument (the caller leaves, nobody else), under member:leave', async () => {
    const { app: opened, calls } = await open(memberLeave);
    const res = await send(opened, 'POST', `/api/orgs/${ORG_ID}/leave`, {});
    expect(res.status).toBe(200);
    expect(calls.leave).toEqual([[]]);
    expect(calls.input).toEqual({ userId: ACTOR, orgId: ORG_ID, action: 'member:leave' });
  });

  it('the org and the user come from the path: headers and query naming another org or user change nothing', async () => {
    const { app: opened, calls } = await open(memberRoleChange);
    const res = await send(
      opened,
      'PATCH',
      `/api/orgs/${ORG_ID}/members/${TARGET}?orgId=${OTHER_ORG}&userId=${OTHER_ORG}`,
      { role: 'viewer' },
      { 'x-org-id': OTHER_ORG, 'x-user-id': OTHER_ORG },
    );
    expect(res.status).toBe(200);
    expect(calls.input).toMatchObject({ orgId: ORG_ID });
    expect((calls.changeRole[0] as { userId: string }).userId).toBe(TARGET);
  });

  it('a path user id that is not a UUID is passed on as it is: refusing it (the same 404) is the repository, before the lock', async () => {
    const { app: opened, calls } = await open(memberRemove);
    await send(opened, 'DELETE', `/api/orgs/${ORG_ID}/members/not-a-uuid`, {});
    expect((calls.remove[0] as { userId: string }).userId).toBe('not-a-uuid');
  });
});

describe('the answers are exact key sets, built field by field', () => {
  const joined = new Date('2026-12-02T08:00:00.000Z');

  it('GET: { members: [{ userId, name, email, role, joinedAt }] }, a Date as an ISO string, extra repository keys not published', async () => {
    const { app: opened, calls } = await open(memberList, {
      list: () =>
        Promise.resolve([
          {
            userId: ACTOR,
            name: 'Ada',
            email: 'ada@example.test',
            role: 'owner',
            joinedAt: joined,
            membershipId: 'must-not-leak',
            createdBy: 'must-not-leak',
          },
        ]),
    });
    const res = await send(opened, 'GET', `/api/orgs/${ORG_ID}/members`);
    expect(res.status).toBe(200);
    expect(calls.list).toBe(1);
    const body = parseJson(res) as { members: Record<string, unknown>[] };
    expect(Object.keys(body)).toEqual(['members']);
    expect(Object.keys(body.members[0] ?? {}).sort()).toEqual([
      'email',
      'joinedAt',
      'name',
      'role',
      'userId',
    ]);
    expect(body.members[0]).toEqual({
      userId: ACTOR,
      name: 'Ada',
      email: 'ada@example.test',
      role: 'owner',
      joinedAt: joined.toISOString(),
    });
    expect(res.text).not.toContain('must-not-leak');
  });

  it('GET: an email the repository withheld is a null that stays in the answer (the key is always present)', async () => {
    const { app: opened } = await open(
      memberList,
      {
        list: () =>
          Promise.resolve([
            { userId: TARGET, name: 'Bo', email: null, role: 'viewer', joinedAt: joined },
          ]),
      },
      'viewer',
    );
    const res = await send(opened, 'GET', `/api/orgs/${ORG_ID}/members`);
    const body = parseJson(res) as { members: { email: unknown }[] };
    expect(body.members[0]).toHaveProperty('email', null);
    expect(res.text).not.toContain('@');
  });

  it('PATCH: { member: { userId, role }, changed } and nothing from the repository beyond that', async () => {
    const { app: opened } = await open(memberRoleChange, {
      changeRole: () =>
        Promise.resolve({
          member: { userId: TARGET, role: 'admin', secret: 'must-not-leak' },
          changed: false,
          audit: 'must-not-leak',
        }),
    });
    const res = await send(opened, 'PATCH', `/api/orgs/${ORG_ID}/members/${TARGET}`, {
      role: 'admin',
    });
    expect(res.status).toBe(200);
    expect(parseJson(res)).toEqual({ member: { userId: TARGET, role: 'admin' }, changed: false });
    expect(res.text).not.toContain('must-not-leak');
  });

  it('DELETE and POST leave: { member: { userId, role } } and nothing more', async () => {
    const del = await open(memberRemove, {
      remove: () =>
        Promise.resolve({ member: { userId: TARGET, role: 'viewer', secret: 'must-not-leak' } }),
    });
    const removed = await send(del.app, 'DELETE', `/api/orgs/${ORG_ID}/members/${TARGET}`, {});
    expect(parseJson(removed)).toEqual({ member: { userId: TARGET, role: 'viewer' } });
    expect(removed.text).not.toContain('must-not-leak');
    await del.app.close();

    const leave = await open(memberLeave, {
      leave: () =>
        Promise.resolve({ member: { userId: ACTOR, role: 'member', secret: 'must-not-leak' } }),
    });
    const left = await send(leave.app, 'POST', `/api/orgs/${ORG_ID}/leave`, {});
    expect(parseJson(left)).toEqual({ member: { userId: ACTOR, role: 'member' } });
    expect(left.text).not.toContain('must-not-leak');
  });
});

describe('domain errors from the repository become a fixed status and code (no message, no id)', () => {
  const rows: [string, () => Error, number, string][] = [
    ['LastOwnerError', () => new LastOwnerError(), 409, 'last_owner'],
    ['FreshSessionRequiredError', () => new FreshSessionRequiredError(), 403, 'reauth_required'],
    ['OrgBusyError', () => new OrgBusyError(), 503, 'org_busy'],
    ['ForbiddenError', () => new ForbiddenError('member:remove'), 403, 'forbidden'],
    ['NotFoundError', () => new NotFoundError('member', TARGET), 404, 'not_found'],
    [
      'ConflictError (the compare-and-set)',
      () => new ConflictError('changed concurrently'),
      409,
      'conflict',
    ],
  ];

  it.each(rows)('PATCH: %s', async (_name, make, status, code) => {
    const { app: opened } = await open(memberRoleChange, {
      changeRole: () => Promise.reject(make()),
    });
    const res = await send(opened, 'PATCH', `/api/orgs/${ORG_ID}/members/${TARGET}`, {
      role: 'admin',
    });
    expect(res.status).toBe(status);
    expect(res.text).toBe(exact(code, res));
    expect(res.text).not.toContain(TARGET);
    expect(opened.logs.lines.join('\n')).not.toContain('must keep at least one active owner');
  });

  it('DELETE and POST leave map the same way (a sole owner leaving is 409 last_owner)', async () => {
    const del = await open(memberRemove, { remove: () => Promise.reject(new OrgBusyError()) });
    const busy = await send(del.app, 'DELETE', `/api/orgs/${ORG_ID}/members/${TARGET}`, {});
    expect([busy.status, busy.text]).toEqual([503, exact('org_busy', busy)]);
    await del.app.close();

    const leave = await open(memberLeave, { leave: () => Promise.reject(new LastOwnerError()) });
    const last = await send(leave.app, 'POST', `/api/orgs/${ORG_ID}/leave`, {});
    expect([last.status, last.text]).toEqual([409, exact('last_owner', last)]);
  });
});
