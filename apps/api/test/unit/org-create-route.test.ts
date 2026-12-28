import type { Principal } from '@driftguard/core';
import { ConflictError, ValidationError } from '@driftguard/db';
import { afterEach, describe, expect, it } from 'vitest';

import type { ApiDatabase } from '../../src/http/define-route.js';
import { orgCreate } from '../../src/routes/org-create.js';
import { parseJson } from '../support/http.js';
import type { HttpResult } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/** `POST /api/orgs` in isolation (stub database, Docker-free): what it declares, what it accepts, exactly what it returns. */
const USER = '0190a000-0000-7000-8000-00000000000a';
const NEW_ORG = '0190a000-0000-7000-8000-0000000000c1';
const principal: Principal = {
  kind: 'user',
  userId: USER,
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
  calls: { userId: string; input: unknown }[];
}
async function open(
  behaviour: () => Promise<{ orgId: string; membershipId: string }> = () =>
    Promise.resolve({ orgId: NEW_ORG, membershipId: 'm-1' }),
): Promise<{ app: StubApp; seen: Seen }> {
  const seen: Seen = { calls: [] };
  const db: ApiDatabase = {
    withMember: () => Promise.reject(new Error('not expected')),
    createOrgWithOwner: (userId, input) => {
      seen.calls.push({ userId, input });
      return behaviour();
    },
  };
  app = await openStubApp({
    routes: [orgCreate],
    db,
    resolvePrincipal: () => Promise.resolve(principal),
  });
  return { app, seen };
}

const post = (opened: StubApp, body: unknown): Promise<HttpResult> =>
  opened.server.request({
    method: 'POST',
    path: '/api/orgs',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });

const exact = (code: string, res: HttpResult): string =>
  JSON.stringify({ error: { code, requestId: res.headers['x-request-id'] } });

describe('POST /api/orgs: the declaration', () => {
  it('is a self-scoped write: action org:create, audit org.created, verified email, 5 per hour', () => {
    expect(orgCreate).toMatchObject({
      method: 'POST',
      path: '/api/orgs',
      scope: 'self',
      action: 'org:create',
      audit: 'org.created',
      hasBody: true,
      requireVerifiedEmail: true,
      rateLimit: { max: 5, windowMs: 3_600_000 },
    });
    expect(orgCreate.params).toEqual({});
  });
});

describe('POST /api/orgs: the body is strict', () => {
  it.each([
    ['id', { id: NEW_ORG }],
    ['orgId', { orgId: NEW_ORG }],
    ['ownerId', { ownerId: USER }],
    ['role', { role: 'owner' }],
    ['userId', { userId: USER }],
    ['an arbitrary key', { admin: true }],
  ])(
    '%s next to a valid slug and name: 400 invalid_body and nothing is created',
    async (_n, extra) => {
      const { app: opened, seen } = await open();
      const res = await post(opened, { slug: 'acme', name: 'Acme', ...extra });
      expect(res.status).toBe(400);
      expect(res.text).toBe(exact('invalid_body', res));
      expect(seen.calls).toEqual([]);
    },
  );

  it.each([
    ['missing slug', { name: 'Acme' }],
    ['missing name', { slug: 'acme' }],
    ['slug is not a string', { slug: 1, name: 'Acme' }],
    ['name is an object', { slug: 'acme', name: { first: 'x' } }],
    ['empty object', {}],
    ['an array', []],
  ])('%s: 400 invalid_body', async (_n, body) => {
    const { app: opened, seen } = await open();
    const res = await post(opened, body);
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.calls).toEqual([]);
  });

  it('the value rules stay in the db schema: its ValidationError is the same 400 invalid_body and echoes nothing', async () => {
    const { app: opened } = await open(() =>
      Promise.reject(new ValidationError('invalid input: slug: SECRET-SLUG-VALUE')),
    );
    const res = await post(opened, { slug: 'Not A Slug', name: 'Acme' });
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(res.text).not.toContain('SECRET-SLUG-VALUE');
  });
});

describe('POST /api/orgs: success', () => {
  it('201 with { org: { id, slug, name }, role: "owner" } and nothing else; the PRINCIPAL is the owner', async () => {
    const { app: opened, seen } = await open();
    const res = await post(opened, { slug: 'acme', name: 'Acme' });
    expect(res.status).toBe(201);
    expect(parseJson(res)).toEqual({
      org: { id: NEW_ORG, slug: 'acme', name: 'Acme' },
      role: 'owner',
    });
    expect(Object.keys(parseJson(res) as object).sort()).toEqual(['org', 'role']);
    expect(seen.calls).toEqual([{ userId: USER, input: { slug: 'acme', name: 'Acme' } }]);
    expect(res.headers['set-cookie']).toBeUndefined();
  });
});

describe('POST /api/orgs: conflicts', () => {
  it('orgs_slug_unique is 409 and the body is EXACTLY the slug_taken error: no field, no message, no constraint', async () => {
    const { app: opened } = await open(() =>
      Promise.reject(
        new ConflictError('a row with the same unique key already exists', 'orgs_slug_unique'),
      ),
    );
    const res = await post(opened, { slug: 'acme', name: 'Acme' });
    expect(res.status).toBe(409);
    expect(res.text).toBe(exact('slug_taken', res));
    expect(res.text).not.toContain('orgs_slug_unique');
    expect(res.text).not.toContain('unique key');
  });

  it.each([
    // M2c-1: projects_org_slug_unique now has its own code (project_slug_taken), so an unmapped name stands in here
    ['another constraint', 'some_other_unique'],
    ['no constraint name', undefined],
    ['a prototype key', 'constructor'],
    ['a prototype key (__proto__)', '__proto__'],
  ])('%s stays the generic conflict, never slug_taken', async (_n, constraint) => {
    const { app: opened } = await open(() => Promise.reject(new ConflictError('dup', constraint)));
    const res = await post(opened, { slug: 'acme', name: 'Acme' });
    expect(res.status).toBe(409);
    expect(res.text).toBe(exact('conflict', res));
  });
});
