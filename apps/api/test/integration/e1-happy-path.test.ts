import { randomBytes } from 'node:crypto';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { orgCreationRowsByUrl } from '../../../../packages/db/test/harness/owner-url.js';
import { parseJson } from '../support/http.js';
import { snapshot } from '../support/route-cases.js';
import { addressBook, openStack } from '../support/stack.js';
import type { Stack } from '../support/stack.js';
import { postOrg, signedInUser } from '../support/users.js';

/**
 * E1 (spec §8, M2c-1): the whole journey over HTTP with nothing stubbed. Sign up, read the mailed link from the in-memory
 * sink (the same `EmailSink` interface the dev file sink implements: spec says "dev sink", see the notes), verify, sign
 * in, create an org, create a project, read it back, rename and archive it, rename the org. Then, as the OWNER role,
 * read the audit trail and the table counts back: exactly the events this journey caused, with actor, target and details.
 */
const next = addressBook(30);
let stack: Stack;
beforeAll(async () => {
  stack = await openStack();
});
afterAll(async () => {
  await stack.close();
});

const slug = (prefix: string): string => `${prefix}-${randomBytes(5).toString('hex')}`;
const UUID_V7 = /^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('E1: sign up -> verify -> create org -> create project -> change both', () => {
  it('every step answers what the contract says, and the trail holds exactly the events this journey caused', async () => {
    const before = await snapshot(stack);
    const user = await signedInUser(stack, next());
    const cookie = { from: user.address, headers: { cookie: user.cookie } };

    // org
    const orgSlug = slug('e1');
    const created = await postOrg(stack, user, { slug: orgSlug, name: 'E1 org' });
    expect(created.status).toBe(201);
    const orgId = (parseJson(created) as { org: { id: string } }).org.id;
    expect(orgId).toMatch(UUID_V7);

    const orgRead = await stack.request({ path: `/api/orgs/${orgId}`, ...cookie });
    expect(orgRead.status).toBe(200);
    expect((parseJson(orgRead) as { role: string }).role).toBe('owner');

    // project: create
    const projectSlug = slug('proj');
    const made = await stack.json(
      'POST',
      `/api/orgs/${orgId}/projects`,
      { slug: projectSlug, name: 'E1 project', gatePolicy: { on_inconclusive: 'block' } },
      cookie,
    );
    expect(made.status).toBe(201);
    const project = (parseJson(made) as { project: Record<string, unknown> }).project;
    expect(Object.keys(project).sort()).toEqual([
      'archivedAt',
      'createdAt',
      'gatePolicy',
      'id',
      'name',
      'slug',
    ]);
    expect(project).toMatchObject({
      slug: projectSlug,
      name: 'E1 project',
      archivedAt: null,
      gatePolicy: { on_inconclusive: 'block' },
    });
    const projectId = project.id as string;
    expect(projectId).toMatch(UUID_V7);

    // project: read one, list
    const one = await stack.request({
      path: `/api/orgs/${orgId}/projects/${projectId}`,
      ...cookie,
    });
    expect(one.status).toBe(200);
    expect((parseJson(one) as { project: unknown }).project).toEqual(project);
    const list = await stack.request({ path: `/api/orgs/${orgId}/projects`, ...cookie });
    expect(list.status).toBe(200);
    expect(parseJson(list)).toEqual({ projects: [project] });

    // a duplicate slug is the declared 409 and writes nothing
    const countBeforeDuplicate = await snapshot(stack);
    const duplicate = await stack.json(
      'POST',
      `/api/orgs/${orgId}/projects`,
      { slug: projectSlug, name: 'Same slug' },
      cookie,
    );
    expect(duplicate.status).toBe(409);
    expect((parseJson(duplicate) as { error: { code: string } }).error.code).toBe(
      'project_slug_taken',
    );
    expect(await snapshot(stack), 'a refused duplicate writes no row and no audit event').toEqual(
      countBeforeDuplicate,
    );

    // project: rename, then archive
    const renamed = await stack.json(
      'PATCH',
      `/api/orgs/${orgId}/projects/${projectId}`,
      { name: 'E1 project renamed' },
      cookie,
    );
    expect(renamed.status).toBe(200);
    expect((parseJson(renamed) as { project: Record<string, unknown> }).project).toMatchObject({
      id: projectId,
      name: 'E1 project renamed',
      archivedAt: null,
    });
    const archived = await stack.json(
      'PATCH',
      `/api/orgs/${orgId}/projects/${projectId}`,
      { archived: true },
      cookie,
    );
    expect(archived.status).toBe(200);
    const archivedProject = (parseJson(archived) as { project: { archivedAt: unknown } }).project;
    expect(typeof archivedProject.archivedAt).toBe('string');
    const listed = await stack.request({ path: `/api/orgs/${orgId}/projects`, ...cookie });
    expect((parseJson(listed) as { projects: { id: string }[] }).projects.map((p) => p.id)).toEqual(
      [projectId],
    ); // archived projects stay in the list (the owner decision), with archivedAt set

    // org: rename
    const renamedOrg = await stack.json(
      'PATCH',
      `/api/orgs/${orgId}`,
      { name: 'E1 org renamed' },
      cookie,
    );
    expect(renamedOrg.status).toBe(200);
    expect(parseJson(renamedOrg)).toMatchObject({
      org: { id: orgId, slug: orgSlug, name: 'E1 org renamed' },
      role: 'owner',
    });

    // members (M2c-3): the only gate for migration 0013 (column grant and co-member policy) through the real sign-up flow.
    // A GET writes nothing, so the exact row and audit counts below do not move.
    const members = await stack.request({ path: `/api/orgs/${orgId}/members`, ...cookie });
    expect(members.status).toBe(200);
    const listed1 = (parseJson(members) as { members: Record<string, unknown>[] }).members;
    expect(listed1).toHaveLength(1);
    expect(listed1[0]).toMatchObject({ userId: user.userId, email: user.email, role: 'owner' });
    expect(Object.keys(listed1[0] ?? {}).sort()).toEqual([
      'email',
      'joinedAt',
      'name',
      'role',
      'userId',
    ]);

    // read-back as the owner role: rows
    const after = await snapshot(stack);
    const added = (table: string): number =>
      (after[table]?.rows ?? Number.NaN) - (before[table]?.rows ?? Number.NaN);
    expect(added('orgs')).toBe(1);
    expect(added('memberships')).toBe(1);
    expect(added('projects')).toBe(1);
    expect(added('audit_events')).toBe(6);

    const rows = await orgCreationRowsByUrl(stack.db.ownerUrl, orgId);
    expect(rows.orgs).toEqual([{ id: orgId, slug: orgSlug, name: 'E1 org renamed' }]);
    expect(rows.memberships).toEqual([
      { userId: user.userId, role: 'owner', createdBy: `user:${user.userId}` },
    ]);

    // read-back as the owner role: the trail, in (action, write order)
    const actor = `user:${user.userId}`;
    expect(rows.audit.map((e) => e.action)).toEqual([
      'member.added',
      'org.created',
      'org.updated',
      'project.created',
      'project.updated',
      'project.updated',
    ]);
    for (const event of rows.audit) expect(event.actor, event.action).toBe(actor);
    const byAction = (action: string) => rows.audit.filter((e) => e.action === action);
    expect(byAction('org.updated')).toEqual([
      {
        action: 'org.updated',
        actor,
        targetType: 'org',
        targetId: orgId,
        details: { fields: ['name'] },
      },
    ]);
    expect(byAction('project.created')).toEqual([
      {
        action: 'project.created',
        actor,
        targetType: 'project',
        targetId: projectId,
        details: { slug: projectSlug },
      },
    ]);
    expect(byAction('project.updated')).toEqual([
      {
        action: 'project.updated',
        actor,
        targetType: 'project',
        targetId: projectId,
        details: { fields: ['name'] },
      },
      {
        action: 'project.updated',
        actor,
        targetType: 'project',
        targetId: projectId,
        details: { fields: ['archived'], archived: true },
      },
    ]);
    // the trail is ids, flags and field names: no value the caller sent
    const trail = JSON.stringify(rows.audit);
    for (const secret of ['E1 org renamed', 'E1 project renamed', 'E1 project', 'E1 org']) {
      expect(trail, secret).not.toContain(secret);
    }
  });
});
