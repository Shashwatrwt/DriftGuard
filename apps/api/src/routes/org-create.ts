import { z } from 'zod';

import { defineRoute } from '../http/define-route.js';

/**
 * Org creation (spec G2, T5 layer 1, T16, N08, N16; ADR 0016). The caller becomes the first owner.
 *
 * - The body names a slug and a name and nothing else: `id`, `orgId`, `ownerId` and any other key are refused by the
 *   strict schema, and `createOrgWithOwner` has no id parameter. The VALUE rules (slug pattern, length, clean text)
 *   stay in the db's own input schema, the single source; its `ValidationError` is the same 400.
 * - The owner is the authenticated principal, never anything from the request.
 * - The pipeline requires a verified email (403 `email_unverified`) and applies the per-user limit (5 per hour) before
 *   this body is parsed. Both are declarations, not matrix rows (ADR 0016).
 * - A slug conflict is 409 `slug_taken` and nothing else (`mapRepoError`); the audit events are written by
 *   `createOrgWithOwner` in the same transaction (I4).
 * - The response is built field by field. `cleanText` only refines (no transform), so the echoed values are the stored ones.
 */
export const orgCreate = defineRoute({
  method: 'POST',
  path: '/api/orgs',
  scope: 'self',
  action: 'org:create',
  audit: 'org.created',
  requireVerifiedEmail: true,
  rateLimit: { max: 5, windowMs: 3_600_000 },
  body: z.strictObject({ slug: z.string(), name: z.string() }),
  run: async ({ principal, body }, deps) => {
    const created = await deps.createOrgWithOwner(principal.userId, {
      slug: body.slug,
      name: body.name,
    });
    return {
      status: 201,
      body: { org: { id: created.orgId, slug: body.slug, name: body.name }, role: 'owner' },
    };
  },
});
