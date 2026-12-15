import { gatePolicySchema } from '@driftguard/core';
import { and, asc, eq, isNull } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';

import { NotFoundError } from '../errors.js';
import { orgs, projects } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { guard, parse } from './helpers.js';
import { createOrgInput, createProjectInput, idSchema, updateProjectInput } from './inputs.js';
import type { OrgRepo, ProjectRepo } from './types.js';

/** `orgs` and `projects`. Every query filters on the tenant explicitly as well as through RLS. */
export function orgRepo(tx: TenantTx, orgId: string): OrgRepo {
  return {
    create: (raw) =>
      guard(async () => {
        const input = parse(createOrgInput, raw);
        // The org row's id IS the tenant id (spec §6 org bootstrap): the caller picked it in withTenant.
        const [row] = await tx
          .insert(orgs)
          .values({ id: orgId, slug: input.slug, name: input.name })
          .returning();
        if (row === undefined) throw new Error('insert returned no row');
        return row;
      }),
    get: async () => (await tx.select().from(orgs).where(eq(orgs.id, orgId)).limit(1))[0] ?? null,
  };
}

export function projectRepo(tx: TenantTx, orgId: string): ProjectRepo {
  const get = async (id: string) =>
    (
      await tx
        .select()
        .from(projects)
        .where(and(eq(projects.orgId, orgId), eq(projects.id, parse(idSchema, id))))
        .limit(1)
    )[0] ?? null;
  return {
    create: (raw) =>
      guard(async () => {
        const input = parse(createProjectInput, raw);
        const [row] = await tx
          .insert(projects)
          .values({
            orgId,
            id: uuidv7(),
            slug: input.slug,
            name: input.name,
            gatePolicy: input.gatePolicy ?? parse(gatePolicySchema, {}),
          })
          .returning();
        if (row === undefined) throw new Error('insert returned no row');
        return row;
      }),
    get,
    getBySlug: async (slug) =>
      (
        await tx
          .select()
          .from(projects)
          .where(and(eq(projects.orgId, orgId), eq(projects.slug, slug)))
          .limit(1)
      )[0] ?? null,
    list: (options) =>
      tx
        .select()
        .from(projects)
        .where(
          options?.includeArchived === true
            ? eq(projects.orgId, orgId)
            : and(eq(projects.orgId, orgId), isNull(projects.archivedAt)),
        )
        .orderBy(asc(projects.slug)),
    update: (id, raw) =>
      guard(async () => {
        const patch = parse(updateProjectInput, raw);
        const where = and(eq(projects.orgId, orgId), eq(projects.id, parse(idSchema, id)));
        if (Object.keys(patch).length === 0) {
          const current = await get(id);
          if (current === null) throw new NotFoundError('project', id);
          return current;
        }
        const [row] = await tx.update(projects).set(patch).where(where).returning();
        if (row === undefined) throw new NotFoundError('project', id);
        return row;
      }),
  };
}
