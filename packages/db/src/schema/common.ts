import { sql } from 'drizzle-orm';
import { check, pgPolicy, timestamp } from 'drizzle-orm/pg-core';
import type { AnyPgColumn } from 'drizzle-orm/pg-core';

/** Spec §2.6 (r4): untrusted jsonb content is limited to 1 MiB of jsonb text. */
export const MAX_JSON_BYTES = 1_048_576;

export const createdAt = () =>
  timestamp('created_at', { withTimezone: true }).notNull().defaultNow();

/**
 * The single RLS policy every table carries (spec §6). `app_current_org()` is defined in the custom
 * migration 0000. FORCE ROW LEVEL SECURITY is applied in the custom migration 0002 (Drizzle 0.45 has no
 * API for it, spec D20).
 */
export const tenantPolicy = (column: 'org_id' | 'id' = 'org_id') =>
  pgPolicy('tenant_isolation', {
    as: 'permissive',
    for: 'all',
    using: sql.raw(`${column} = app_current_org()`),
    withCheck: sql.raw(`${column} = app_current_org()`),
  });

export const jsonSizeCheck = (name: string, column: AnyPgColumn) =>
  check(name, sql`octet_length(${column}::text) <= ${sql.raw(String(MAX_JSON_BYTES))}`);
