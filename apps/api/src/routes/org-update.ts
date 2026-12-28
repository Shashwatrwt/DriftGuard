import { z } from 'zod';

import { defineRoute } from '../http/define-route.js';
import { orgBody } from './org.js';

/**
 * Rename the org (M2c-1, `org:update`, owner and admin). The body is `{ name }` and nothing else: the slug is immutable
 * (the grant is `UPDATE (name)`), and an org id, member or timestamp in the body is a 400 (N17). The org is the PATH's.
 * The `org.updated` audit row is written by `repos.orgs.update` on the same transaction (door-bound, ADR 0017). The value
 * rules for `name` live in the db schema; its `ValidationError` is the same 400 `invalid_body`.
 */
export const orgUpdate = defineRoute({
  method: 'PATCH',
  path: '/api/orgs/:orgId',
  scope: 'org',
  action: 'org:update',
  audit: 'org.updated',
  body: z.strictObject({ name: z.string() }),
  run: async (call, repos, member) => {
    const org = await repos.orgs.update({ name: call.body.name });
    return { status: 200, body: orgBody(org, member.role) };
  },
});
