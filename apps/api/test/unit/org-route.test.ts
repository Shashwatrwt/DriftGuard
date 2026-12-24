import type { Principal } from '@driftguard/core';
import type { MemberContext, TenantRepos } from '@driftguard/db';
import { afterEach, describe, expect, it } from 'vitest';

import type { ApiDatabase } from '../../src/http/define-route.js';
import { orgRead } from '../../src/routes/org.js';
import { parseJson } from '../support/http.js';
import { openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/** `GET /api/orgs/:orgId` in isolation (stub database, Docker-free): what it declares and exactly what it returns. */
const ORG_ID = '0190aaaa-0000-7000-8000-000000000001';
const principal: Principal = {
  kind: 'user',
  userId: 'user-1',
  sessionId: 'session-1',
  emailVerified: true,
  sessionCreatedAt: new Date(),
};

let app: StubApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Seen {
  input?: unknown;
}
async function open(
  row: unknown,
  role: MemberContext['role'] = 'viewer',
): Promise<{ app: StubApp; seen: Seen }> {
  const seen: Seen = {};
  const db: ApiDatabase = {
    withMember: (input, fn) => {
      seen.input = input;
      const repos = { orgs: { get: () => Promise.resolve(row) } } as unknown as TenantRepos;
      return fn(repos, { role, actor: `user:${principal.userId}`, userId: principal.userId });
    },
    createOrgWithOwner: () => Promise.reject(new Error('not expected')),
  };
  app = await openStubApp({
    routes: [orgRead],
    db,
    resolvePrincipal: () => Promise.resolve(principal),
  });
  return { app, seen };
}

describe('GET /api/orgs/:orgId', () => {
  it('is an org-scoped read: action org:read, no body, no audit, one path parameter', () => {
    expect(orgRead).toMatchObject({
      method: 'GET',
      path: '/api/orgs/:orgId',
      scope: 'org',
      action: 'org:read',
      audit: undefined,
      hasBody: false,
    });
    expect(orgRead.params).toEqual({});
  });

  it('answers { org: { id, slug, name, createdAt }, role } and nothing else, with the role from the membership', async () => {
    const created = new Date('2026-12-24T00:00:00Z');
    const { app: opened, seen } = await open(
      { id: ORG_ID, slug: 'acme', name: 'Acme', createdAt: created, internalNote: 'must not leak' },
      'admin',
    );
    const res = await opened.server.request({ path: `/api/orgs/${ORG_ID}` });
    expect(res.status).toBe(200);
    const body = parseJson(res) as { org: Record<string, unknown>; role: string };
    expect(Object.keys(body).sort()).toEqual(['org', 'role']);
    expect(Object.keys(body.org).sort()).toEqual(['createdAt', 'id', 'name', 'slug']);
    expect(body).toEqual({
      org: { id: ORG_ID, slug: 'acme', name: 'Acme', createdAt: created.toISOString() },
      role: 'admin',
    });
    expect(res.text).not.toContain('must not leak');
    expect(seen.input).toEqual({ userId: 'user-1', orgId: ORG_ID, action: 'org:read' });
  });

  it('an org row that is not there is the same 404 as an unknown path', async () => {
    const { app: opened } = await open(null);
    const res = await opened.server.request({ path: `/api/orgs/${ORG_ID}` });
    const unknown = await opened.server.request({ path: '/api/nothing-here' });
    expect(res.status).toBe(404);
    expect(unknown.status).toBe(404);
    const a = parseJson(res) as { error: { code: string } };
    const b = parseJson(unknown) as { error: { code: string } };
    expect(a.error.code).toBe('not_found');
    expect(b.error.code).toBe('not_found');
  });
});
