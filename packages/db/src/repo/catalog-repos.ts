import { configHash } from '@driftguard/core';
import { and, asc, eq, sql } from 'drizzle-orm';
import { v7 as uuidv7 } from 'uuid';

import { NotFoundError } from '../errors.js';
import { agents, agentVersions, datasets } from '../schema/index.js';
import type { TenantTx } from '../tenant/with-tenant.js';
import { guard, parse } from './helpers.js';
import {
  createAgentInput,
  createDatasetInput,
  getOrCreateAgentVersionInput,
  idSchema,
  updateAgentInput,
  updateDatasetInput,
} from './inputs.js';
import type { AgentRepo, AgentVersionRepo, DatasetRepo } from './types.js';

export function datasetRepo(tx: TenantTx, orgId: string): DatasetRepo {
  const get = async (id: string) =>
    (
      await tx
        .select()
        .from(datasets)
        .where(and(eq(datasets.orgId, orgId), eq(datasets.id, parse(idSchema, id))))
        .limit(1)
    )[0] ?? null;
  return {
    create: (raw) =>
      guard(async () => {
        const input = parse(createDatasetInput, raw);
        const [row] = await tx
          .insert(datasets)
          .values({
            orgId,
            id: uuidv7(),
            projectId: input.projectId,
            name: input.name,
            description: input.description ?? null,
          })
          .returning();
        if (row === undefined) throw new Error('insert returned no row');
        return row;
      }),
    get,
    list: (projectId) =>
      tx
        .select()
        .from(datasets)
        .where(and(eq(datasets.orgId, orgId), eq(datasets.projectId, parse(idSchema, projectId))))
        .orderBy(asc(datasets.name)),
    update: (id, raw) =>
      guard(async () => {
        const patch = parse(updateDatasetInput, raw);
        if (Object.keys(patch).length === 0) {
          const current = await get(id);
          if (current === null) throw new NotFoundError('dataset', id);
          return current;
        }
        const [row] = await tx
          .update(datasets)
          .set(patch)
          .where(and(eq(datasets.orgId, orgId), eq(datasets.id, parse(idSchema, id))))
          .returning();
        if (row === undefined) throw new NotFoundError('dataset', id);
        return row;
      }),
  };
}

export function agentRepo(tx: TenantTx, orgId: string): AgentRepo {
  const get = async (id: string) =>
    (
      await tx
        .select()
        .from(agents)
        .where(and(eq(agents.orgId, orgId), eq(agents.id, parse(idSchema, id))))
        .limit(1)
    )[0] ?? null;
  return {
    create: (raw) =>
      guard(async () => {
        const input = parse(createAgentInput, raw);
        const [row] = await tx
          .insert(agents)
          .values({
            orgId,
            id: uuidv7(),
            projectId: input.projectId,
            name: input.name,
            description: input.description ?? null,
          })
          .returning();
        if (row === undefined) throw new Error('insert returned no row');
        return row;
      }),
    get,
    list: (projectId) =>
      tx
        .select()
        .from(agents)
        .where(and(eq(agents.orgId, orgId), eq(agents.projectId, parse(idSchema, projectId))))
        .orderBy(asc(agents.name)),
    update: (id, raw) =>
      guard(async () => {
        const patch = parse(updateAgentInput, raw);
        if (Object.keys(patch).length === 0) {
          const current = await get(id);
          if (current === null) throw new NotFoundError('agent', id);
          return current;
        }
        const [row] = await tx
          .update(agents)
          .set(patch)
          .where(and(eq(agents.orgId, orgId), eq(agents.id, parse(idSchema, id))))
          .returning();
        if (row === undefined) throw new NotFoundError('agent', id);
        return row;
      }),
  };
}

export function agentVersionRepo(tx: TenantTx, orgId: string): AgentVersionRepo {
  return {
    getOrCreate: (raw) =>
      guard(async () => {
        const input = parse(getOrCreateAgentVersionInput, raw);
        const [agent] = await tx
          .select({ id: agents.id })
          .from(agents)
          .where(and(eq(agents.orgId, orgId), eq(agents.id, input.agentId)))
          .limit(1);
        if (agent === undefined) throw new NotFoundError('agent', input.agentId);

        const hash = configHash(input.config);
        const existing = async () =>
          (
            await tx
              .select()
              .from(agentVersions)
              .where(
                and(
                  eq(agentVersions.orgId, orgId),
                  eq(agentVersions.agentId, input.agentId),
                  eq(agentVersions.configHash, hash),
                ),
              )
              .limit(1)
          )[0];
        const found = await existing();
        if (found !== undefined) return { version: found, created: false };

        // A concurrent writer with a different config can take the same version number: that surfaces as
        // ConflictError (unique violation) and the caller retries. Same config: ON CONFLICT returns nothing
        // and we read the winner.
        const [{ latest } = { latest: 0 }] = await tx
          .select({ latest: sql<number>`coalesce(max(${agentVersions.version}), 0)::int` })
          .from(agentVersions)
          .where(and(eq(agentVersions.orgId, orgId), eq(agentVersions.agentId, input.agentId)));
        const [row] = await tx
          .insert(agentVersions)
          .values({
            orgId,
            id: uuidv7(),
            agentId: input.agentId,
            version: latest + 1,
            config: input.config,
            configHash: hash,
            gitSha: input.gitSha ?? null,
          })
          .onConflictDoNothing({
            target: [agentVersions.orgId, agentVersions.agentId, agentVersions.configHash],
          })
          .returning();
        if (row !== undefined) return { version: row, created: true };
        const winner = await existing();
        if (winner === undefined) throw new Error('agent version vanished after conflict');
        return { version: winner, created: false };
      }),
    get: async (id) =>
      (
        await tx
          .select()
          .from(agentVersions)
          .where(and(eq(agentVersions.orgId, orgId), eq(agentVersions.id, parse(idSchema, id))))
          .limit(1)
      )[0] ?? null,
    list: (agentId) =>
      tx
        .select()
        .from(agentVersions)
        .where(
          and(eq(agentVersions.orgId, orgId), eq(agentVersions.agentId, parse(idSchema, agentId))),
        )
        .orderBy(asc(agentVersions.version)),
  };
}
