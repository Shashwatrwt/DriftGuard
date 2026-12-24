import type { Principal } from '@driftguard/core';
import { ForbiddenError, NotFoundError } from '@driftguard/db';
import type { MemberContext, TenantRepos, WithMemberInput } from '@driftguard/db';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { z } from 'zod';

import { buildRouteTable, defineRoute } from '../../src/http/define-route.js';
import type { ApiDatabase } from '../../src/http/define-route.js';
import { parseJson } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/**
 * The request pipeline (spec §4.1) with a fake database, so every ordering claim is observable in a call log:
 * authenticate -> withMember (membership, then can()) -> strict body parse INSIDE the transaction -> handler -> response
 * written only after `withMember` has returned. Real-database and real-session variants are N01/N03/N11.
 */

const USER = '0190a000-0000-7000-8000-00000000000a';
const ORG = '0190a000-0000-7000-8000-0000000000b1';
const OTHER_ORG = '0190a000-0000-7000-8000-0000000000b2';
const principal: Principal = {
  kind: 'user',
  userId: USER,
  sessionId: 'session-1',
  emailVerified: true,
  sessionCreatedAt: new Date('2026-12-01T00:00:00Z'),
};

type Mode = 'allow' | 'forbidden' | 'notfound' | 'plain-error';
interface State {
  principal: Principal | null;
  principalError: boolean;
  mode: Mode;
  calls: string[];
  withMemberInputs: WithMemberInput[];
  gate: Promise<void> | undefined;
}
const state: State = {
  principal,
  principalError: false,
  mode: 'allow',
  calls: [],
  withMemberInputs: [],
  gate: undefined,
};

const db: ApiDatabase = {
  withMember: async (input, fn) => {
    state.calls.push('withMember:enter');
    state.withMemberInputs.push(input);
    // Mirrors the real order (ADR 0017): membership and can() first, `fn` only when both pass.
    if (state.mode === 'notfound') throw new NotFoundError('org');
    if (state.mode === 'forbidden') throw new ForbiddenError(input.action);
    if (state.mode === 'plain-error') throw new Error('secret detail PIPELINE-SENTINEL');
    const member: MemberContext = {
      role: 'admin',
      actor: `user:${input.userId}`,
      userId: input.userId,
    };
    const out = await fn({} as TenantRepos, member);
    state.calls.push('fn:done');
    await state.gate;
    state.calls.push('commit');
    return out;
  },
  createOrgWithOwner: (userId, input) => {
    state.calls.push(`createOrgWithOwner:${userId}:${input.slug}`);
    return Promise.resolve({ orgId: 'new-org', membershipId: 'new-membership' });
  },
};

const noteRun = (name: string): void => {
  state.calls.push(`run:${name}`);
};

const routes = buildRouteTable([
  defineRoute({
    method: 'GET',
    path: '/api/who',
    scope: 'self',
    action: 'me:read',
    run: ({ principal: p }) => {
      noteRun('who');
      return Promise.resolve({ status: 200, body: { userId: p.userId } });
    },
  }),
  defineRoute({
    method: 'POST',
    path: '/api/things',
    scope: 'self',
    action: 'org:create',
    body: z.strictObject({ slug: z.string(), name: z.string() }),
    audit: 'org.created',
    run: async ({ principal: p, body }, deps) => {
      noteRun('things');
      const created = await deps.createOrgWithOwner(p.userId, body);
      return { status: 201, body: { orgId: created.orgId } };
    },
  }),
  defineRoute({
    method: 'GET',
    path: '/api/orgs/:orgId',
    scope: 'org',
    action: 'org:read',
    run: ({ params }, _repos, member) => {
      noteRun('org-get');
      return Promise.resolve({ status: 200, body: { orgId: params.orgId, role: member.role } });
    },
  }),
  defineRoute({
    method: 'GET',
    path: '/api/orgs/:orgId/projects/:projectId',
    scope: 'org',
    action: 'project:read',
    params: { projectId: 'project' },
    run: ({ params }) => {
      noteRun('project-get');
      return Promise.resolve({ status: 200, body: { ...params } });
    },
  }),
  defineRoute({
    method: 'POST',
    path: '/api/orgs/:orgId/projects',
    scope: 'org',
    action: 'project:create',
    body: z.strictObject({ name: z.string().min(1) }),
    audit: 'org.created',
    run: ({ body }) => {
      noteRun('project-post');
      return Promise.resolve({ status: 201, body: { name: body.name } });
    },
  }),
]);

let stub: StubApp;
beforeAll(async () => {
  stub = await openStubApp({
    db,
    routes,
    resolvePrincipal: () => {
      if (state.principalError)
        return Promise.reject(new Error('session store down PIPELINE-SENTINEL'));
      return Promise.resolve(state.principal);
    },
  });
});
afterAll(async () => {
  await stub.close();
});
beforeEach(() => {
  state.principal = principal;
  state.principalError = false;
  state.mode = 'allow';
  state.calls = [];
  state.withMemberInputs = [];
  state.gate = undefined;
});

const get = (path: string, headers: Record<string, string> = {}) =>
  stub.server.request({ path, headers });
const post = (path: string, body: unknown) =>
  stub.server.request({ method: 'POST', path, headers: JSON_HEADERS, body: JSON.stringify(body) });

describe('positive control: an authenticated, allowed request runs the handler', () => {
  it('self route: the principal reaches the handler; withMember is never involved', async () => {
    const res = await get('/api/who');
    expect(res.status).toBe(200);
    expect(parseJson(res)).toEqual({ userId: USER });
    expect(state.calls).toEqual(['run:who']);
  });

  it('org route: withMember is called once with the principal, the PATH org and the declared action', async () => {
    const res = await get(`/api/orgs/${ORG}`);
    expect(res.status).toBe(200);
    expect(parseJson(res)).toEqual({ orgId: ORG, role: 'admin' });
    expect(state.withMemberInputs).toEqual([{ userId: USER, orgId: ORG, action: 'org:read' }]);
  });

  it('only declared path parameters reach the handler, with orgId', async () => {
    const res = await get(`/api/orgs/${ORG}/projects/${OTHER_ORG}`);
    expect(parseJson(res)).toEqual({ orgId: ORG, projectId: OTHER_ORG });
  });
});

describe('authentication comes first and fails closed', () => {
  it.each([
    ['self GET', () => get('/api/who')],
    ['self POST', () => post('/api/things', { slug: 's', name: 'n' })],
    ['org GET', () => get(`/api/orgs/${ORG}`)],
    ['org POST', () => post(`/api/orgs/${ORG}/projects`, { name: 'n' })],
  ])('no principal: %s is 401 with a fixed body; nothing else runs', async (_name, call) => {
    state.principal = null;
    const res = await call();
    expect(res.status).toBe(401);
    const body = parseJson(res) as { error: { code: string; requestId: string } };
    expect(body.error.code).toBe('unauthenticated');
    expect(Object.keys(body.error).sort()).toEqual(['code', 'requestId']);
    expect(state.calls).toEqual([]);
  });

  it('a failing session lookup is a fixed 500, not a pass, and leaks nothing', async () => {
    state.principalError = true;
    const res = await get('/api/who');
    expect(res.status).toBe(500);
    expect(res.text).not.toContain('PIPELINE-SENTINEL');
    expect(stub.logs.lines.join('\n')).not.toContain('PIPELINE-SENTINEL');
    expect(state.calls).toEqual([]);
  });
});

describe('N17 (unit level): the org id comes from the path only (I3)', () => {
  it('an x-org-id header and an ?orgId= query are ignored', async () => {
    await get(`/api/orgs/${ORG}?orgId=${OTHER_ORG}`, {
      'x-org-id': OTHER_ORG,
      'x-driftguard-org': OTHER_ORG,
    });
    expect(state.withMemberInputs.map((i) => i.orgId)).toEqual([ORG]);
  });

  it('an orgId in a body is rejected by the strict schema, after authorisation, and never used', async () => {
    const res = await post(`/api/orgs/${ORG}/projects`, { name: 'n', orgId: OTHER_ORG });
    expect(res.status).toBe(400);
    expect(parseJson(res)).toMatchObject({ error: { code: 'invalid_body' } });
    expect(state.withMemberInputs.map((i) => i.orgId)).toEqual([ORG]);
    expect(state.calls).not.toContain('run:project-post');
  });
});

describe('authorisation precedes validation (spec §4.1 step 5)', () => {
  it('denied + invalid body is 403, not 400: the caller learns nothing about the schema', async () => {
    state.mode = 'forbidden';
    const res = await post(`/api/orgs/${ORG}/projects`, { nonsense: true });
    expect(res.status).toBe(403);
    expect(parseJson(res)).toMatchObject({ error: { code: 'forbidden' } });
    expect(res.text).not.toContain('invalid_body');
    expect(state.calls).toEqual(['withMember:enter']);
  });

  it('allowed + unknown field is 400 invalid_body, the handler does not run, and the body is not echoed', async () => {
    const res = await post(`/api/orgs/${ORG}/projects`, { name: 'n', ownerId: 'ECHO-SENTINEL' });
    expect(res.status).toBe(400);
    expect(parseJson(res)).toMatchObject({ error: { code: 'invalid_body' } });
    expect(res.text).not.toContain('ECHO-SENTINEL');
    expect(state.calls).toEqual(['withMember:enter']);
  });

  it('allowed + valid body runs the handler', async () => {
    const res = await post(`/api/orgs/${ORG}/projects`, { name: 'n' });
    expect(res.status).toBe(201);
    expect(state.calls).toContain('run:project-post');
  });

  it('a self route: an unknown field is 400 and createOrgWithOwner is not called', async () => {
    const res = await post('/api/things', { slug: 's', name: 'n', id: 'x' });
    expect(res.status).toBe(400);
    expect(state.calls).toEqual([]);
  });

  it('a self route: a valid body reaches createOrgWithOwner with the PRINCIPAL as the owner', async () => {
    const res = await post('/api/things', { slug: 's1', name: 'n' });
    expect(res.status).toBe(201);
    expect(state.calls).toEqual(['run:things', `createOrgWithOwner:${USER}:s1`]);
  });
});

describe('domain errors map to fixed responses', () => {
  it('ForbiddenError: 403 and the handler does not run', async () => {
    state.mode = 'forbidden';
    const res = await get(`/api/orgs/${ORG}`);
    expect(res.status).toBe(403);
    expect(parseJson(res)).toMatchObject({ error: { code: 'forbidden' } });
    expect(state.calls).toEqual(['withMember:enter']);
  });

  it('NotFoundError: 404 with the same body shape and code as an unknown path (T10)', async () => {
    state.mode = 'notfound';
    const res = await get(`/api/orgs/${ORG}`);
    const unknown = await get('/api/no-such-route');
    expect(res.status).toBe(404);
    expect(unknown.status).toBe(404);
    const a = parseJson(res) as { error: Record<string, unknown> };
    const b = parseJson(unknown) as { error: Record<string, unknown> };
    expect(a.error.code).toBe('not_found');
    expect(Object.keys(a.error).sort()).toEqual(Object.keys(b.error).sort());
    expect(a.error.code).toBe(b.error.code);
  });

  it('a non-domain error is a fixed 500 with no message in the body or the log', async () => {
    state.mode = 'plain-error';
    const res = await get(`/api/orgs/${ORG}`);
    expect(res.status).toBe(500);
    expect(parseJson(res)).toMatchObject({ error: { code: 'internal_error' } });
    expect(res.text).not.toContain('PIPELINE-SENTINEL');
    expect(stub.logs.lines.join('\n')).not.toContain('PIPELINE-SENTINEL');
  });
});

describe('the response is written after withMember has returned (after commit)', () => {
  it('while the transaction is still open the client has no response; after it returns, it does', async () => {
    let release: () => void = () => undefined;
    state.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const pending = get(`/api/orgs/${ORG}`);
    for (let i = 0; i < 100 && !state.calls.includes('fn:done'); i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(state.calls).toContain('fn:done');
    const early = await Promise.race([
      pending.then(() => 'responded'),
      new Promise<string>((resolve) =>
        setTimeout(() => {
          resolve('waiting');
        }, 150),
      ),
    ]);
    expect(early).toBe('waiting');
    release();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(state.calls.slice(-2)).toEqual(['fn:done', 'commit']);
  });
});
