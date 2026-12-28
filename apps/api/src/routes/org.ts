import { NotFoundError } from '@driftguard/db';

import { defineRoute } from '../http/define-route.js';

/**
 * The caller's own org and their role in it. The org id is the path's and nothing else (I3, N17); `withMember` has
 * already proved an active membership and `org:read` before this runs. The body is built field by field, so a column
 * added to `orgs` later is not published by accident.
 */
interface OrgRow {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly createdAt: Date;
}

/** The org answer, built field by field and shared by `GET` and `PATCH` so the two can never publish different shapes. */
export function orgBody(org: OrgRow, role: string): { org: object; role: string } {
  return {
    org: { id: org.id, slug: org.slug, name: org.name, createdAt: org.createdAt },
    role,
  };
}

export const orgRead = defineRoute({
  method: 'GET',
  path: '/api/orgs/:orgId',
  scope: 'org',
  action: 'org:read',
  run: async (_call, repos, member) => {
    const org = await repos.orgs.get();
    // An active membership implies the org row (composite FK), so this is unreachable in practice; it is the same 404
    // as any other missing org, never a 500 and never a different body.
    if (org === null) throw new NotFoundError('org');
    return { status: 200, body: orgBody(org, member.role) };
  },
});
