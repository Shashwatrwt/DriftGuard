import pg from 'pg';

import { buildRepos } from './repo/build-repos.js';
import type { TenantRepos } from './repo/types.js';
import { withTenant as withTenantTx } from './tenant/with-tenant.js';

export interface DatabaseOptions {
  /** Pool size. Every withTenant call holds one connection for the whole transaction. */
  maxConnections?: number | undefined;
}

export interface Database {
  /**
   * Runs `fn` in ONE transaction scoped to `orgId`. The transaction stays open until `fn` settles, so `fn`
   * must only do database work through `repos`: no LLM, network or other long-running calls inside it
   * (spec §6, ADR 0009).
   */
  withTenant<T>(orgId: string, fn: (repos: TenantRepos) => Promise<T>): Promise<T>;
  close(): Promise<void>;
}

export function createDatabase(connectionString: string, options: DatabaseOptions = {}): Database {
  const pool = new pg.Pool({ connectionString, max: options.maxConnections ?? 10 });
  return {
    withTenant: (orgId, fn) => withTenantTx(pool, orgId, (tx) => fn(buildRepos(tx, orgId))),
    close: () => pool.end(),
  };
}
