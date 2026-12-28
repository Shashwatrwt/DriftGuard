import { eq } from 'drizzle-orm';

import { NotFoundError, ValidationError } from '../errors.js';
import { orgs } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { emitAudit } from './audit-emit.js';
import { buildRepos } from './build-repos.js';
import { guard, parse } from './helpers.js';
import { updateOrgInput, updateProjectInput } from './inputs.js';
import type { MemberRepos } from './types.js';

type ProjectField = 'name' | 'gatePolicy' | 'archived';

/**
 * The repositories `withMember` hands out (ADR 0017 item 32, M2c-1). Reads and every method not named here are the base
 * repositories, unchanged. The org-scoped WRITES that have an audit action write their `audit_events` row on the SAME
 * transaction and with the actor `withMember` verified (I4): the caller cannot forget the row, cannot name another actor,
 * and a failure of either statement rolls back both. The same method names on `withTenant` repositories (workers, M1
 * fixtures) do NOT audit; the generated test in `member-repos-audit.test.ts` lists every write method of this door and
 * fails for one that is neither audited nor explicitly pending.
 *
 * Audit details carry ids and field NAMES only, never a value (§3.3 "never content"): a rename is visible as
 * `fields: ['name']`, not as the new name.
 */
export function buildMemberRepos(tx: TenantTx, orgId: string, actor: string): MemberRepos {
  const base = buildRepos(tx, orgId);

  return {
    ...base,
    orgs: {
      ...base.orgs,
      update: (raw) =>
        guard(async () => {
          const patch = parse(updateOrgInput, raw);
          const [row] = await tx
            .update(orgs)
            .set({ name: patch.name })
            .where(eq(orgs.id, orgId))
            .returning();
          if (row === undefined) throw new NotFoundError('org', orgId);
          await emitAudit(tx, {
            orgId,
            actor,
            action: 'org.updated',
            targetType: 'org',
            targetId: orgId,
            details: { fields: ['name'] },
          });
          return row;
        }),
    },
    projects: {
      ...base.projects,
      create: (raw) =>
        guard(async () => {
          const project = await base.projects.create(raw);
          await emitAudit(tx, {
            orgId,
            actor,
            action: 'project.created',
            targetType: 'project',
            targetId: project.id,
            details: { slug: project.slug },
          });
          return project;
        }),
      update: (id, raw) =>
        guard(async () => {
          const patch = parse(updateProjectInput, raw);
          // Canonical order, so the same patch always yields the same details. `undefined` is "not part of this patch".
          const fields: ProjectField[] = [];
          if (patch.name !== undefined) fields.push('name');
          if (patch.gatePolicy !== undefined) fields.push('gatePolicy');
          if (patch.archivedAt !== undefined) fields.push('archived');
          if (fields.length === 0) throw new ValidationError('an update needs at least one field');
          // The base update filters on org and id (and RLS does too); a row that is not ours is a NotFoundError BEFORE
          // any audit row is written.
          const project = await base.projects.update(id, raw);
          await emitAudit(tx, {
            orgId,
            actor,
            action: 'project.updated',
            targetType: 'project',
            targetId: project.id,
            details: fields.includes('archived')
              ? { fields, archived: patch.archivedAt !== null }
              : { fields },
          });
          return project;
        }),
    },
  };
}
