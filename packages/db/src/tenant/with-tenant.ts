import { sql } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import type { NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Pool } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type TenantTx = Parameters<Parameters<NodePgDatabase['transaction']>[0]>[0];

/**
 * Runs `fn` in one transaction whose tenant is `orgId`. The tenant is set with
 * `set_config('app.org_id', $1, true)`: transaction-local (spec V6), so it cannot outlive the transaction
 * on a pooled connection (D17). Never use a session-level SET or `set_config(..., false)`.
 *
 * M1a: minimal and deliberately NOT exported from the package. The tenant-bound repositories are M1b.
 * Authorisation (is the caller allowed to act for this org?) is M2's job; RLS only isolates.
 */
export async function withTenant<T>(
  pool: Pool,
  orgId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  if (!UUID.test(orgId)) throw new TypeError('orgId must be a UUID');
  return drizzle(pool).transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('app.org_id', ${orgId}, true)`);
    return fn(tx);
  });
}

/**
 * Like `withTenant`, and also sets the caller's identity for the transaction: `app.user_id`, read by
 * `app_current_user()` in the first-owner guard on `memberships` (M2 spec §3.4). Both settings are transaction-local
 * (`is_local = true`), so neither survives COMMIT or ROLLBACK on a pooled connection (N25).
 *
 * Not exported from the package. Today only `createOrgWithOwner` uses it; M2b-2's `withMember` will too. This file
 * is the only place allowed to call `set_config` (ESLint `sqlGuard`, P6a source test).
 */
export async function withTenantUser<T>(
  pool: Pool,
  orgId: string,
  userId: string,
  fn: (tx: TenantTx) => Promise<T>,
): Promise<T> {
  if (!UUID.test(orgId)) throw new TypeError('orgId must be a UUID');
  if (!UUID.test(userId)) throw new TypeError('userId must be a UUID');
  return drizzle(pool).transaction(async (tx) => {
    await tx.execute(
      sql`SELECT set_config('app.org_id', ${orgId}, true), set_config('app.user_id', ${userId}, true)`,
    );
    return fn(tx);
  });
}
