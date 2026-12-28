import type { Principal } from '@driftguard/core';
import { ConflictError, NotFoundError } from '@driftguard/db';
import type { MemberContext, MemberRepos } from '@driftguard/db';
import { afterEach, describe, expect, it } from 'vitest';

import type { ApiDatabase } from '../../src/http/define-route.js';
import {
  projectCreate,
  projectList,
  projectRead,
  projectUpdate,
} from '../../src/routes/projects.js';
import { parseJson } from '../support/http.js';
import type { HttpResult } from '../support/http.js';
import { JSON_HEADERS, openStubApp } from '../support/stub-app.js';
import type { StubApp } from '../support/stub-app.js';

/** The four project routes in isolation (stub database, Docker-free): declarations, strict bodies, exact outputs, archive rules. */
const ORG_ID = '0190aaaa-0000-7000-8000-000000000001';
const OTHER_ORG = '0190aaaa-0000-7000-8000-000000000002';
const PROJECT_ID = '0190bbbb-0000-7000-8000-000000000001';
const principal: Principal = {
  kind: 'user',
  userId: 'user-1',
  sessionId: 'session-1',
  emailVerified: true,
  sessionCreatedAt: new Date(),
};
const CREATED = new Date('2026-12-24T00:00:00Z');
const ARCHIVED_FIRST = new Date('2026-12-25T10:00:00Z');

interface Row {
  id: string;
  orgId: string;
  slug: string;
  name: string;
  gatePolicy: { schema_version: number; on_inconclusive: string };
  archivedAt: Date | null;
  createdAt: Date;
  internalNote: string;
}
const row = (over: Partial<Row> = {}): Row => ({
  id: PROJECT_ID,
  orgId: ORG_ID,
  slug: 'alpha',
  name: 'Alpha',
  gatePolicy: { schema_version: 1, on_inconclusive: 'block' },
  archivedAt: null,
  createdAt: CREATED,
  internalNote: 'must not leak',
  ...over,
});
const DTO_KEYS = ['archivedAt', 'createdAt', 'gatePolicy', 'id', 'name', 'slug'];

let app: StubApp | undefined;
afterEach(async () => {
  await app?.close();
  app = undefined;
});

interface Seen {
  input?: unknown;
  calls: { method: string; args: unknown[] }[];
}
interface Behaviour {
  get?: (id: string) => Promise<Row | null>;
  list?: () => Promise<Row[]>;
  create?: (input: unknown) => Promise<Row>;
  update?: (id: string, patch: Record<string, unknown>) => Promise<Row>;
}
async function open(
  behaviour: Behaviour = {},
  role: MemberContext['role'] = 'owner',
): Promise<{ app: StubApp; seen: Seen }> {
  const seen: Seen = { calls: [] };
  const record =
    <A extends unknown[], R>(method: string, fn: (...args: A) => R) =>
    (...args: A): R => {
      seen.calls.push({ method, args });
      return fn(...args);
    };
  const db: ApiDatabase = {
    withMember: (input, fn) => {
      seen.input = input;
      const repos = {
        projects: {
          get: record('get', behaviour.get ?? (() => Promise.resolve(row()))),
          list: record('list', behaviour.list ?? (() => Promise.resolve([row()]))),
          create: record(
            'create',
            behaviour.create ?? ((i: unknown) => Promise.resolve(row(i as Partial<Row>))),
          ),
          update: record(
            'update',
            behaviour.update ??
              ((_id: string, patch: Record<string, unknown>) =>
                Promise.resolve(row(patch as Partial<Row>))),
          ),
        },
      } as unknown as MemberRepos;
      return fn(repos, { role, actor: `user:${principal.userId}`, userId: principal.userId });
    },
    createOrgWithOwner: () => Promise.reject(new Error('not expected')),
  };
  app = await openStubApp({
    routes: [projectList, projectCreate, projectRead, projectUpdate],
    db,
    resolvePrincipal: () => Promise.resolve(principal),
  });
  return { app, seen };
}

const send = (
  opened: StubApp,
  method: 'GET' | 'POST' | 'PATCH',
  path: string,
  body?: unknown,
): Promise<HttpResult> =>
  opened.server.request({
    method,
    path,
    ...(body === undefined ? {} : { headers: JSON_HEADERS, body: JSON.stringify(body) }),
  });
const exact = (code: string, res: HttpResult): string =>
  JSON.stringify({ error: { code, requestId: res.headers['x-request-id'] } });
const projectsPath = `/api/orgs/${ORG_ID}/projects`;
const onePath = `${projectsPath}/${PROJECT_ID}`;

describe('the declarations', () => {
  it('list and read are project:read, no body, no audit; read has the project path parameter', () => {
    expect(projectList).toMatchObject({
      method: 'GET',
      path: '/api/orgs/:orgId/projects',
      scope: 'org',
      action: 'project:read',
      audit: undefined,
      hasBody: false,
    });
    expect(projectList.params).toEqual({});
    expect(projectRead).toMatchObject({
      method: 'GET',
      path: '/api/orgs/:orgId/projects/:projectId',
      action: 'project:read',
      audit: undefined,
      hasBody: false,
    });
    expect(projectRead.params).toEqual({ projectId: 'project' });
  });

  it('create and update are writes with the audit action the db door emits', () => {
    expect(projectCreate).toMatchObject({
      method: 'POST',
      path: '/api/orgs/:orgId/projects',
      scope: 'org',
      action: 'project:create',
      audit: 'project.created',
      hasBody: true,
    });
    expect(projectCreate.params).toEqual({});
    expect(projectUpdate).toMatchObject({
      method: 'PATCH',
      path: '/api/orgs/:orgId/projects/:projectId',
      scope: 'org',
      action: 'project:update',
      audit: 'project.updated',
      hasBody: true,
    });
    expect(projectUpdate.params).toEqual({ projectId: 'project' });
  });
});

describe('GET list and GET one', () => {
  it('list answers { projects: [...] } with every project (archived included) as the DTO, nothing else', async () => {
    const { app: opened, seen } = await open({
      list: () =>
        Promise.resolve([row(), row({ id: 'p2', slug: 'beta', archivedAt: ARCHIVED_FIRST })]),
    });
    const res = await send(opened, 'GET', projectsPath);
    expect(res.status).toBe(200);
    const body = parseJson(res) as { projects: Record<string, unknown>[] };
    expect(Object.keys(body)).toEqual(['projects']);
    expect(body.projects).toHaveLength(2);
    for (const p of body.projects) expect(Object.keys(p).sort()).toEqual(DTO_KEYS);
    expect(body.projects[1]).toMatchObject({
      slug: 'beta',
      archivedAt: ARCHIVED_FIRST.toISOString(),
    });
    expect(body.projects[0]).toMatchObject({ archivedAt: null });
    expect(res.text).not.toContain('must not leak');
    expect(res.text).not.toContain('orgId');
    expect(seen.calls).toEqual([{ method: 'list', args: [{ includeArchived: true }] }]);
    expect(seen.input).toEqual({ userId: 'user-1', orgId: ORG_ID, action: 'project:read' });
  });

  it('an empty org answers { projects: [] }', async () => {
    const { app: opened } = await open({ list: () => Promise.resolve([]) });
    const res = await send(opened, 'GET', projectsPath);
    expect(res.status).toBe(200);
    expect(parseJson(res)).toEqual({ projects: [] });
  });

  it('read answers { project } as the DTO with exact values', async () => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'GET', onePath);
    expect(res.status).toBe(200);
    expect(parseJson(res)).toEqual({
      project: {
        id: PROJECT_ID,
        slug: 'alpha',
        name: 'Alpha',
        gatePolicy: { schema_version: 1, on_inconclusive: 'block' },
        archivedAt: null,
        createdAt: CREATED.toISOString(),
      },
    });
    expect(res.text).not.toContain('must not leak');
    expect(seen.calls).toEqual([{ method: 'get', args: [PROJECT_ID] }]);
  });

  it('a project that is not there is the same 404 as an unknown path', async () => {
    const { app: opened } = await open({ get: () => Promise.resolve(null) });
    const res = await send(opened, 'GET', onePath);
    const unknown = await send(opened, 'GET', '/api/nothing-here');
    expect(res.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect((parseJson(res) as { error: { code: string } }).error.code).toBe('not_found');
    expect((parseJson(unknown) as { error: { code: string } }).error.code).toBe('not_found');
  });
});

describe('POST /api/orgs/:orgId/projects', () => {
  it('201 with { project } built from the row the repo returned; the input is the strict body, nothing else', async () => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'POST', projectsPath, {
      slug: 'alpha',
      name: 'Alpha',
      gatePolicy: { on_inconclusive: 'block' },
    });
    expect(res.status).toBe(201);
    const body = parseJson(res) as { project: Record<string, unknown> };
    expect(Object.keys(body)).toEqual(['project']);
    expect(Object.keys(body.project).sort()).toEqual(DTO_KEYS);
    expect(body.project).toMatchObject({ id: PROJECT_ID, slug: 'alpha', name: 'Alpha' });
    expect(res.text).not.toContain('must not leak');
    expect(seen.calls).toHaveLength(1);
    expect(seen.calls[0]?.method).toBe('create');
    // the PARSED policy: the schema fills the default schema_version, so the repo never sees a half-specified object
    expect(seen.calls[0]?.args).toEqual([
      { slug: 'alpha', name: 'Alpha', gatePolicy: { schema_version: 1, on_inconclusive: 'block' } },
    ]);
    expect(seen.input).toEqual({ userId: 'user-1', orgId: ORG_ID, action: 'project:create' });
  });

  it('gatePolicy is optional: absent stays absent (the db applies the defaults)', async () => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'POST', projectsPath, { slug: 'alpha', name: 'Alpha' });
    expect(res.status).toBe(201);
    expect(seen.calls[0]?.args).toEqual([{ slug: 'alpha', name: 'Alpha' }]);
  });

  it.each([
    ['id', { id: PROJECT_ID }],
    ['orgId', { orgId: OTHER_ORG }],
    ['org_id', { org_id: OTHER_ORG }],
    ['archivedAt', { archivedAt: '2020-01-01T00:00:00Z' }],
    ['an arbitrary key', { admin: true }],
    ['orgId inside gatePolicy', { gatePolicy: { on_inconclusive: 'block', orgId: OTHER_ORG } }],
    ['id inside gatePolicy', { gatePolicy: { on_inconclusive: 'block', id: OTHER_ORG } }],
  ])('%s next to a valid body: 400 invalid_body, nothing written', async (_n, extra) => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'POST', projectsPath, {
      slug: 'alpha',
      name: 'Alpha',
      ...extra,
    });
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.calls).toEqual([]);
  });

  it.each([
    ['missing slug', { name: 'Alpha' }],
    ['missing name', { slug: 'alpha' }],
    ['gatePolicy is a string', { slug: 'alpha', name: 'Alpha', gatePolicy: 'block' }],
    ['empty object', {}],
  ])('%s: 400 invalid_body', async (_n, body) => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'POST', projectsPath, body);
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.calls).toEqual([]);
  });

  it('projects_org_slug_unique is 409 project_slug_taken, the body is EXACTLY that error and names no constraint', async () => {
    const { app: opened } = await open({
      create: () =>
        Promise.reject(
          new ConflictError(
            'a row with the same unique key already exists',
            'projects_org_slug_unique',
          ),
        ),
    });
    const res = await send(opened, 'POST', projectsPath, { slug: 'alpha', name: 'Alpha' });
    expect(res.status).toBe(409);
    expect(res.text).toBe(exact('project_slug_taken', res));
    expect(res.text).not.toContain('projects_org_slug_unique');
  });

  it('orgs_slug_unique (the other org constraint) is NOT project_slug_taken here', async () => {
    const { app: opened } = await open({
      create: () => Promise.reject(new ConflictError('dup', 'orgs_slug_unique')),
    });
    const res = await send(opened, 'POST', projectsPath, { slug: 'alpha', name: 'Alpha' });
    expect(res.status).toBe(409);
    expect(res.text).not.toContain('project_slug_taken');
  });
});

describe('PATCH /api/orgs/:orgId/projects/:projectId', () => {
  it('a name-only patch passes ONLY name to the repo (no archivedAt, no gatePolicy), answers { project }', async () => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'PATCH', onePath, { name: 'Renamed' });
    expect(res.status).toBe(200);
    expect(Object.keys(parseJson(res) as object)).toEqual(['project']);
    const updates = seen.calls.filter((c) => c.method === 'update');
    expect(updates).toEqual([{ method: 'update', args: [PROJECT_ID, { name: 'Renamed' }] }]);
    expect(seen.input).toEqual({ userId: 'user-1', orgId: ORG_ID, action: 'project:update' });
  });

  it('gatePolicy replaces the whole object: the repo gets the parsed policy and nothing else', async () => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'PATCH', onePath, {
      gatePolicy: { on_inconclusive: 'neutral' },
    });
    expect(res.status).toBe(200);
    const updates = seen.calls.filter((c) => c.method === 'update');
    expect(updates).toHaveLength(1);
    const patch = updates[0]?.args[1] as Record<string, unknown>;
    expect(Object.keys(patch)).toEqual(['gatePolicy']);
    expect(patch.gatePolicy).toEqual({ schema_version: 1, on_inconclusive: 'neutral' });
  });

  it('archived: true on a live project sets archivedAt to a Date (the SERVER clock), the client supplies none', async () => {
    const { app: opened, seen } = await open();
    const before = Date.now();
    const res = await send(opened, 'PATCH', onePath, { archived: true });
    const after = Date.now();
    expect(res.status).toBe(200);
    const patch = seen.calls.find((c) => c.method === 'update')?.args[1] as {
      archivedAt: Date;
    };
    expect(patch.archivedAt).toBeInstanceOf(Date);
    expect(patch.archivedAt.getTime()).toBeGreaterThanOrEqual(before);
    expect(patch.archivedAt.getTime()).toBeLessThanOrEqual(after);
  });

  it('archived: true on an already archived project KEEPS the first timestamp', async () => {
    const { app: opened, seen } = await open({
      get: () => Promise.resolve(row({ archivedAt: ARCHIVED_FIRST })),
    });
    const res = await send(opened, 'PATCH', onePath, { archived: true });
    expect(res.status).toBe(200);
    const patch = seen.calls.find((c) => c.method === 'update')?.args[1] as { archivedAt: Date };
    expect(patch.archivedAt.getTime()).toBe(ARCHIVED_FIRST.getTime());
  });

  it('archived: false clears archivedAt to null', async () => {
    const { app: opened, seen } = await open({
      get: () => Promise.resolve(row({ archivedAt: ARCHIVED_FIRST })),
    });
    const res = await send(opened, 'PATCH', onePath, { archived: false });
    expect(res.status).toBe(200);
    const patch = seen.calls.find((c) => c.method === 'update')?.args[1] as Record<string, unknown>;
    expect(patch).toEqual({ archivedAt: null });
  });

  it('a patch that does not mention archived never touches archivedAt', async () => {
    const { app: opened, seen } = await open({
      get: () => Promise.resolve(row({ archivedAt: ARCHIVED_FIRST })),
    });
    await send(opened, 'PATCH', onePath, { name: 'Renamed' });
    const patch = seen.calls.find((c) => c.method === 'update')?.args[1] as Record<string, unknown>;
    expect(Object.hasOwn(patch, 'archivedAt')).toBe(false);
  });

  it.each([
    ['slug', { slug: 'other' }],
    ['id', { id: PROJECT_ID }],
    ['orgId', { orgId: OTHER_ORG }],
    ['archivedAt (the client cannot set the timestamp)', { archivedAt: '2020-01-01T00:00:00Z' }],
    ['orgId inside gatePolicy', { gatePolicy: { on_inconclusive: 'block', orgId: OTHER_ORG } }],
  ])('%s next to a valid name: 400 invalid_body, nothing read or written', async (_n, extra) => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'PATCH', onePath, { name: 'Renamed', ...extra });
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.calls).toEqual([]);
  });

  it.each([
    ['an empty patch', {}],
    ['archived is a string', { archived: 'true' }],
    ['name is a number', { name: 1 }],
    ['an array', []],
  ])('%s: 400 invalid_body', async (_n, body) => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'PATCH', onePath, body);
    expect(res.status).toBe(400);
    expect(res.text).toBe(exact('invalid_body', res));
    expect(seen.calls).toEqual([]);
  });

  it('a project that is not there is the 404 of an unknown path, and nothing is updated', async () => {
    const { app: opened, seen } = await open({ get: () => Promise.resolve(null) });
    const res = await send(opened, 'PATCH', onePath, { name: 'Renamed' });
    expect(res.status).toBe(404);
    expect(res.text).toBe(exact('not_found', res));
    expect(seen.calls.some((c) => c.method === 'update')).toBe(false);
  });

  it('a NotFoundError from the repo update is the same 404 (a project that vanished between read and write)', async () => {
    const { app: opened } = await open({
      update: () => Promise.reject(new NotFoundError('project', PROJECT_ID)),
    });
    const res = await send(opened, 'PATCH', onePath, { name: 'Renamed' });
    expect(res.status).toBe(404);
    expect(res.text).toBe(exact('not_found', res));
  });

  it('the org id handed to withMember is the PATH even when the body names another org (which is itself a 400)', async () => {
    const { app: opened, seen } = await open();
    const res = await send(opened, 'PATCH', onePath, { name: 'Renamed', orgId: OTHER_ORG });
    expect(res.status).toBe(400);
    expect(seen.input).toMatchObject({ orgId: ORG_ID }); // authorised against the path org, then the body is refused
    expect(seen.calls).toEqual([]);
    const ok = await send(opened, 'PATCH', onePath, { name: 'Renamed' });
    expect(ok.status).toBe(200);
    expect(seen.input).toMatchObject({ orgId: ORG_ID });
  });
});
