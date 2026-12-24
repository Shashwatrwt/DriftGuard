import { NotFoundError } from '@driftguard/db';
import type { Express } from 'express';
import { z } from 'zod';

import { buildRouteTable, defineRoute, registerRoutes } from '../../src/http/define-route.js';
import type { RouteDeps, RouteTable } from '../../src/http/define-route.js';

/**
 * TEST-ONLY routes (never in the production `ROUTES`; N10 proves the production stack has none). They exist so that,
 * before 2c adds real write and project routes, the DENIED branch of N03 (a route only owner and admin hold) and the
 * MIXED-ID branch of N01 (a child id that belongs to another org, on a GET AND on a write verb) are not vacuous.
 * They are built with the real `defineRoute` and mounted with the real `registerRoutes`, so they run the production
 * pipeline: authenticate, `withMember`, `can()`, strict body parse, then `run`.
 *
 * Both look the child up with `repos.projects.get(id)` and answer `NotFoundError` when it is not in THIS org. That
 * lookup is what makes the mixed-id case meaningful on the write verb too: the PATCH does not write anything, but a
 * PATCH that skipped the lookup would answer 200 for another org's project (sabotage S9 removes it).
 */
export const probeProjectGet = defineRoute({
  method: 'GET',
  path: '/api/orgs/:orgId/probe-projects/:projectId',
  scope: 'org',
  action: 'project:read',
  params: { projectId: 'project' },
  run: async ({ params }, repos) => {
    const project = await repos.projects.get(params.projectId ?? '');
    if (project === null) throw new NotFoundError('project');
    return { status: 200, body: { probe: true, project: { id: project.id, slug: project.slug } } };
  },
});

export const probeProjectPatch = defineRoute({
  method: 'PATCH',
  path: '/api/orgs/:orgId/probe-projects/:projectId',
  scope: 'org',
  action: 'project:update',
  params: { projectId: 'project' },
  body: z.strictObject({ name: z.string().min(1).max(100) }),
  // Declared only: this probe writes nothing, so no audit row is ever produced for it.
  audit: 'org.created',
  run: async ({ params }, repos) => {
    const project = await repos.projects.get(params.projectId ?? '');
    if (project === null) throw new NotFoundError('project');
    return { status: 200, body: { probe: true, project: { id: project.id } } };
  },
});

export const PROBE_ROUTES: RouteTable = buildRouteTable([probeProjectGet, probeProjectPatch]);

/** Mounts the probe routes through the raw test seam with the same pipeline as production. */
export function mountProbeRoutes(app: Express, deps: RouteDeps): void {
  registerRoutes(app, PROBE_ROUTES, deps);
}
