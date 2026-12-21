import { caseContentHash, configHash, suiteHash } from '@driftguard/core';
import { sql } from 'drizzle-orm';
import type { Pool } from 'pg';
import { v7 as uuidv7 } from 'uuid';

import { withTenant } from '../../src/tenant/with-tenant.js';
import type { TenantTx } from '../../src/tenant/with-tenant.js';
import type { TableName } from './tables.js';
import { TABLES } from './tables.js';

export interface SeedIds {
  orgId: string;
  projectId: string;
  datasetId: string;
  caseId: string;
  agentId: string;
  agentVersionId: string;
  runId: string;
  attemptId: string;
  resultId: string;
}

export const newId = (): string => uuidv7();

/**
 * Seeds one complete, valid graph (one row in each of the nine tables) for a new org, as the app role,
 * through the same org-bootstrap path production uses: withTenant(newOrgId) then INSERT the orgs row.
 * Hand-written SQL on purpose: tests exercise the database contract, not the ORM.
 */
export async function seedOrg(pool: Pool, label: string, orgId = newId()): Promise<SeedIds> {
  const ids: SeedIds = {
    orgId,
    projectId: newId(),
    datasetId: newId(),
    caseId: newId(),
    agentId: newId(),
    agentVersionId: newId(),
    runId: newId(),
    attemptId: newId(),
    resultId: newId(),
  };
  // Real hashes and a legal manifest, so the SP5 guard (db:audit after every file) passes on seeded data.
  const caseHash = caseContentHash({
    input: { q: 'hi' },
    expected: null,
    checks: [],
    gateMode: 'statistical',
    tags: [],
  });
  const configHashValue = configHash({ model: 'm' });
  const suite = suiteHash([{ caseId: ids.caseId, contentHash: caseHash }]);
  await withTenant(pool, orgId, async (tx) => {
    await tx.execute(
      sql`INSERT INTO orgs (id, slug, name) VALUES (${orgId}, ${`org-${label}`}, ${`Org ${label}`})`,
    );
    await tx.execute(sql`INSERT INTO projects (org_id, id, slug, name, gate_policy)
      VALUES (${orgId}, ${ids.projectId}, 'proj', 'Project', '{"schema_version":1,"on_inconclusive":"neutral"}')`);
    await tx.execute(sql`INSERT INTO datasets (org_id, id, project_id, name)
      VALUES (${orgId}, ${ids.datasetId}, ${ids.projectId}, 'dataset')`);
    await tx.execute(sql`INSERT INTO cases (org_id, id, dataset_id, key, revision, input, content_hash)
      VALUES (${orgId}, ${ids.caseId}, ${ids.datasetId}, 'case-1', 1, '{"q":"hi"}', ${caseHash})`);
    await tx.execute(sql`INSERT INTO agents (org_id, id, project_id, name)
      VALUES (${orgId}, ${ids.agentId}, ${ids.projectId}, 'agent')`);
    await tx.execute(sql`INSERT INTO agent_versions (org_id, id, agent_id, version, config, config_hash)
      VALUES (${orgId}, ${ids.agentVersionId}, ${ids.agentId}, 1, '{"model":"m"}', ${configHashValue})`);
    await tx.execute(sql`INSERT INTO runs (org_id, id, project_id, dataset_id, agent_version_id, mode, repeats,
        suite_hash, planned_attempts, engine_version, status, "trigger")
      VALUES (${orgId}, ${ids.runId}, ${ids.projectId}, ${ids.datasetId}, ${ids.agentVersionId}, 'live', 1,
        ${suite}, 1, 'test-engine', 'queued', 'manual')`);
    await tx.execute(sql`INSERT INTO run_attempts (org_id, id, run_id, case_id, repeat_index, status)
      VALUES (${orgId}, ${ids.attemptId}, ${ids.runId}, ${ids.caseId}, 0, 'queued')`);
    await tx.execute(sql`INSERT INTO results (org_id, id, attempt_id, check_name, status, score, passed)
      VALUES (${orgId}, ${ids.resultId}, ${ids.attemptId}, 'exact_match', 'ok', 1, true)`);
  });
  return ids;
}

/**
 * Creates a user the way Better Auth does: as the identity role (`driftguard_auth`), into `auth_users`. Returns the
 * user id. `authPool` must connect as driftguard_auth (db.authUrl).
 */
export async function seedUser(authPool: Pool, label = 'user'): Promise<string> {
  const id = newId();
  await authPool.query('INSERT INTO auth_users (id, name, email) VALUES ($1, $2, $3)', [
    id,
    `Test ${label}`,
    `${label}-${id}@example.test`,
  ]);
  return id;
}

/**
 * NAMED HARNESS EXCEPTION (M2 spec §3.4 "honest limit", §9 M2b-1): adds a membership through the OWNER role. The
 * app role cannot insert a second member (that is what first_owner_guard is for), so tests that need a populated
 * org (admins, viewers, removed members) seed them here. `ownerPool` must connect as driftguard_owner.
 */
export async function seedMember(
  ownerPool: Pool,
  orgId: string,
  userId: string,
  role: 'owner' | 'admin' | 'member' | 'viewer',
  removed = false,
): Promise<string> {
  const id = newId();
  await ownerPool.query(
    `INSERT INTO memberships (org_id, id, user_id, role, created_by, removed_at, removed_by)
     VALUES ($1, $2, $3, $4, 'harness', ${removed ? 'now()' : 'NULL'}, ${removed ? "'harness'" : 'NULL'})`,
    [orgId, id, userId, role],
  );
  return id;
}

/**
 * Owner-role snapshot of every table (N01/N09 "no writes"): row count and an md5 over the sorted text of every row.
 * `ownerPool` must connect as driftguard_owner (BYPASSRLS), otherwise RLS would hide the rows and the comparison
 * would be vacuous; the check below refuses a role that cannot see everything.
 */
export async function snapshotAll(
  ownerPool: Pool,
  tables: readonly string[],
): Promise<Record<string, { rows: number; md5: string }>> {
  const role = await ownerPool.query<{ bypass: boolean }>(
    'SELECT (rolsuper OR rolbypassrls) AS bypass FROM pg_roles WHERE rolname = current_user',
  );
  if (role.rows[0]?.bypass !== true) throw new Error('snapshotAll needs a role that bypasses RLS');
  const out: Record<string, { rows: number; md5: string }> = {};
  for (const table of tables) {
    if (!/^[a-z_]+$/.test(table)) throw new Error(`bad table name ${table}`);
    const { rows } = await ownerPool.query<{ n: string; h: string }>(
      `SELECT count(*) AS n, md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS h FROM "${table}" t`,
    );
    out[table] = { rows: Number(rows[0]?.n), md5: rows[0]?.h ?? '' };
  }
  return out;
}

/** Copies one existing row of `table` visible to the current tenant, with a new id and `overrides`. */
export async function copyRow(
  tx: TenantTx,
  table: Exclude<TableName, 'orgs'>,
  overrides: Record<string, unknown>,
): Promise<void> {
  if (!TABLES.includes(table)) throw new Error(`unknown table ${table}`);
  const t = sql.identifier(table);
  const patch = JSON.stringify({ id: newId(), ...overrides });
  await tx.execute(sql`INSERT INTO ${t}
    SELECT * FROM jsonb_populate_record(NULL::${t}, (SELECT to_jsonb(x) FROM ${t} x LIMIT 1) || ${patch}::jsonb)`);
}

/** pg error fields we assert on. */
export interface PgErrorInfo {
  code: string;
  constraint?: string;
  message: string;
}

/** Runs `fn` and returns the Postgres error it raised (drizzle wraps it in `cause`), or null. */
export async function pgError(fn: () => Promise<unknown>): Promise<PgErrorInfo | null> {
  try {
    await fn();
    return null;
  } catch (error) {
    let e: unknown = error;
    while (e instanceof Error) {
      const candidate = e as Error & { code?: string; constraint?: string };
      if (typeof candidate.code === 'string' && /^[0-9A-Z]{5}$/.test(candidate.code)) {
        return {
          code: candidate.code,
          ...(candidate.constraint === undefined ? {} : { constraint: candidate.constraint }),
          message: candidate.message,
        };
      }
      e = e.cause;
    }
    throw error;
  }
}
