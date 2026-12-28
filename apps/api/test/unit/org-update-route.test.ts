import type { Principal } from '@driftguard/core';
import type { MemberContext, MemberRepos } from '@driftguard/db';
import { afterEach, describe, expect, it } from 'vitest';

import type { ApiDatabase } from '../../src/http/define-route.js';
import { orgUpdate } from '../../src/routes/org-update.js';
import { parseJson } from '../support/http.js';
import type { HttpResult } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/** `PATCH /api/orgs/:orgId` in isolation (stub database, Docker-free): the declaration, the strict body, the exact answer. */
const ORG_ID = '0190aaaa-0000-7000-8000-000000000001';
const OTHER_ORG = '0190aaaa-0000-7000-8000-000000000002';
const principal: Principal = {
  kind: 'user',
  userId: 'user-1',
  sessionId: 'session-1',
  emailVerified: true,
  sessionCreatedAt: new Date(),
};
const CREATED = new Date('2026-12-24T00:00:00Z');

let app: StubApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Seen {
  input?: unknown;
  patches: unknown[];
}
async function open(
  role: MemberContext['role'] = 'owner',
  update: (patch: { name: string }) => Promise<unknown> = (patch) =>
    Promise.resolve({
      id: ORG_ID,
      slug: 'acme',
      name: patch.name,
      createdAt: CREATED,
      internalNote: 'must not leak',
    }),
): Promise<{ app: StubApp; seen: Seen }> {
  const seen: Seen = { patches: [] };
  const db: ApiDatabase = {
    withMember: (input, fn) => {
      seen.input = input;
      const repos = {
        orgs: {
          update: (patch: { name: string }) => {
            seen.patches.push(patch);
            return update(patch);
          },
        },
      } as unknown as MemberRepos;
      return fn(repos, { role, actor: `user:${principal.userId}`, userId: principal.userId });
    },
    createOrgWithOwner: () => Promise.reject(new Error('not expected')),
  };
  app = await openStubApp({
    routes: [orgUpdate],
    db,
    resolvePrincipal: () => Promise.resolve(principal),
  });
  return { app, seen };
}

const patch = (opened: StubApp, body: unknown, orgId = ORG_ID): Promise<HttpResult> =>
  opened.server.request({
    method: 'PATCH',
    path: `/api/orgs/${orgId}`,
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
const exact = (code: string, res: HttpResult): string =>
  JSON.stringify({ error: { code, requestId: res.headers['x-request-id'] } });

describe('PATCH /api/orgs/:orgId: the declaration', () => {
  it('is an org-scoped write: action org:update, audit org.updated, a body, no path parameter besides the org', () => {
    expect(orgUpdate).toMatchObject({
      method: 'PATCH',
      path: '/api/orgs/:orgId',
      scope: 'org',
      action: 'org:update',
      audit: 'org.updated',
      hasBody: true,
    });
    expect(orgUpdate.params).toEqual({});
  });
});

describe('PATCH /api/orgs/:orgId: the body is strict (the slug is immutable, the org is the path)', () => {
  it.each([
    ['slug', { slug: 'other' }],
    ['id', { id: OTHER_ORG }],
    ['orgId', { orgId: OTHER_ORG }],
    ['org_id', { org_id: OTHER_ORG }],
    ['createdAt', { createdAt: '2020-01-01T00:00:00Z' }],
    ['an arbitrary key', { admin: true }],
  ])('%s next to a valid name: 400 invalid_body, nothing written', async (_n, extra) => {
    const { app: opened, seen } = await open();
    const res = await patch(opened, { name: 'New', ...extra });
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.patches).toEqual([]);
  });

  it.each([
    ['empty object', {}],
    ['name is a number', { name: 1 }],
    ['name is an object', { name: { first: 'x' } }],
    ['an array', []],
  ])('%s: 400 invalid_body', async (_n, body) => {
    const { app: opened, seen } = await open();
    const res = await patch(opened, body);
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.patches).toEqual([]);
  });
});

describe('PATCH /api/orgs/:orgId: success', () => {
  it('200 with { org: { id, slug, name, createdAt }, role } built field by field; the role is the membership role', async () => {
    const { app: opened, seen } = await open('admin');
    const res = await patch(opened, { name: 'Renamed' });
    expect(res.status).toBe(200);
    const body = parseJson(res) as { org: Record<string, unknown>; role: string };
    expect(Object.keys(body).sort()).toEqual(['org', 'role']);
    expect(Object.keys(body.org).sort()).toEqual(['createdAt', 'id', 'name', 'slug']);
    expect(body).toEqual({
      org: { id: ORG_ID, slug: 'acme', name: 'Renamed', createdAt: CREATED.toISOString() },
      role: 'admin',
    });
    expect(res.text).not.toContain('must not leak');
    expect(seen.patches).toEqual([{ name: 'Renamed' }]);
    expect(seen.input).toEqual({ userId: 'user-1', orgId: ORG_ID, action: 'org:update' });
  });

  it('the org id handed to withMember is the PATH, whatever the headers or query say', async () => {
    const { app: opened, seen } = await open();
    const res = await opened.server.request({
      method: 'PATCH',
      path: `/api/orgs/${ORG_ID}?orgId=${OTHER_ORG}`,
      headers: { ...JSON_HEADERS, 'x-org-id': OTHER_ORG, 'x-driftguard-org': OTHER_ORG },
      body: JSON.stringify({ name: 'Renamed' }),
    });
    expect(res.status).toBe(200);
    expect(seen.input).toMatchObject({ orgId: ORG_ID });
  });
});
