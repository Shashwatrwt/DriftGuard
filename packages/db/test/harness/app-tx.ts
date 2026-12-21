import type pg from 'pg';

import { pgError } from './seed.js';
import type { PgErrorInfo } from './seed.js';

export interface AppTxContext {
  /** `app.org_id`; omitted = not set. */
  orgId?: string;
  /** `app.user_id`; omitted = not set. */
  userId?: string;
}

/**
 * Runs `fn` in one transaction on a pooled connection with the given transaction-local settings, and COMMITs if it
 * does not throw. Returns the Postgres error it raised (the transaction is then rolled back), or null.
 *
 * Deliberately NOT withTenantUser: these tests simulate buggy or hostile callers that set the two settings to
 * whatever they like (including leaving one unset). Committing on success is intentional: an insert that should
 * have been rejected but was not is then visible to the owner-role snapshot afterwards.
 */
export async function rawAppTx(
  pool: pg.Pool,
  ctx: AppTxContext,
  fn: (client: pg.PoolClient) => Promise<void>,
): Promise<PgErrorInfo | null> {
  return pgError(async () => {
    const client = await pool.connect();
    try {
      await client.query('BEGIN');
      try {
        if (ctx.orgId !== undefined)
          await client.query("SELECT set_config('app.org_id', $1, true)", [ctx.orgId]);
        if (ctx.userId !== undefined)
          await client.query("SELECT set_config('app.user_id', $1, true)", [ctx.userId]);
        await fn(client);
        await client.query('COMMIT');
      } catch (error) {
        await client.query('ROLLBACK');
        throw error;
      }
    } finally {
      client.release();
    }
  });
}
