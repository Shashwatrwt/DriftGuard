import { gatePolicySchema } from '@driftguard/core';
import { NotFoundError } from '@driftguard/db';
import type { Project, UpdateProjectInput } from '@driftguard/db';
import { z } from 'zod';

import { defineRoute } from '../http/define-route.js';

/**
 * The project routes (M2c-1). All four are org routes: the org is the PATH's and nothing else (I3, N17), `withMember` has
 * proved membership and the action before `run`, and the repositories it hands out are bound to that org. The two writes
 * audit through the door (`project.created`, `project.updated`, same transaction, ADR 0017); the bodies are strict at
 * every level, so an org id, an id or a timestamp anywhere in them is a 400.
 *
 * Contract (owner decisions of 2026-12-28): `archived` is a boolean and the server owns the timestamp (the FIRST one is
 * kept while archived); the list returns ALL projects with `archivedAt`; `gatePolicy` REPLACES the whole object; an empty
 * PATCH is a 400; a duplicate slug is 409 `project_slug_taken`; the slug is immutable (the grant is
 * `UPDATE (name, gate_policy, archived_at)`).
 */

/** The project answer, built field by field: `orgId` and any column added later are not published by accident. */
function projectBody(project: Project): object {
  return {
    id: project.id,
    slug: project.slug,
    name: project.name,
    gatePolicy: project.gatePolicy,
    archivedAt: project.archivedAt,
    createdAt: project.createdAt,
  };
}

/**
 * A path id that is not a UUID can match no project: the same 404 as an unknown one (N15), not a 400 that tells a
 * caller which of two malformed shapes they sent.
 */
function projectIdOf(params: Readonly<Record<string, string>>): string {
  const id = params.projectId ?? '';
  if (!z.uuid().safeParse(id).success) throw new NotFoundError('project');
  return id;
}

export const projectList = defineRoute({
  method: 'GET',
  path: '/api/orgs/:orgId/projects',
  scope: 'org',
  action: 'project:read',
  run: async (_call, repos) => {
    const projects = await repos.projects.list({ includeArchived: true });
    return { status: 200, body: { projects: projects.map(projectBody) } };
  },
});

export const projectCreate = defineRoute({
  method: 'POST',
  path: '/api/orgs/:orgId/projects',
  scope: 'org',
  action: 'project:create',
  audit: 'project.created',
  body: z.strictObject({
    slug: z.string(),
    name: z.string(),
    gatePolicy: gatePolicySchema.optional(),
  }),
  run: async (call, repos) => {
    // Only what the client sent is passed on: an absent gatePolicy stays absent and the db applies the defaults.
    const { slug, name, gatePolicy } = call.body;
    const project = await repos.projects.create({
      slug,
      name,
      ...(gatePolicy === undefined ? {} : { gatePolicy }),
    });
    return { status: 201, body: { project: projectBody(project) } };
  },
});

export const projectRead = defineRoute({
  method: 'GET',
  path: '/api/orgs/:orgId/projects/:projectId',
  scope: 'org',
  action: 'project:read',
  params: { projectId: 'project' },
  run: async (call, repos) => {
    const project = await repos.projects.get(projectIdOf(call.params));
    if (project === null) throw new NotFoundError('project');
    return { status: 200, body: { project: projectBody(project) } };
  },
});

export const projectUpdate = defineRoute({
  method: 'PATCH',
  path: '/api/orgs/:orgId/projects/:projectId',
  scope: 'org',
  action: 'project:update',
  audit: 'project.updated',
  params: { projectId: 'project' },
  body: z
    .strictObject({
      name: z.string().optional(),
      gatePolicy: gatePolicySchema.optional(),
      archived: z.boolean().optional(),
    })
    .refine((patch) => Object.values(patch).some((value) => value !== undefined), {
      error: 'at least one field',
    }),
  run: async (call, repos) => {
    const id = projectIdOf(call.params);
    const current = await repos.projects.get(id);
    if (current === null) throw new NotFoundError('project');
    const { name, gatePolicy, archived } = call.body;
    // Only the fields the client sent are written (a name-only PATCH must not touch archived_at or gate_policy, which the
    // grants would allow). `archived: true` keeps the first timestamp; `false` clears it; the client never sends one.
    const patch: UpdateProjectInput = {
      ...(name === undefined ? {} : { name }),
      ...(gatePolicy === undefined ? {} : { gatePolicy }),
      ...(archived === undefined
        ? {}
        : { archivedAt: archived ? (current.archivedAt ?? new Date()) : null }),
    };
    const project = await repos.projects.update(id, patch);
    return { status: 200, body: { project: projectBody(project) } };
  },
});
