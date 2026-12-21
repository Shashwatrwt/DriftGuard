import type { Linter } from 'eslint';

/**
 * Forbids database drivers, the ORM, deep `@driftguard/db/*` imports and Better Auth. Apply everywhere except
 * packages/db and packages/auth.
 */
export const appBoundary: Linter.Config;

/** packages/db only: Better Auth is forbidden, drivers and the ORM are allowed. */
export const dbBoundary: Linter.Config;

/** packages/auth only: allows `pg`, `drizzle-orm`, Better Auth and `@driftguard/db/auth-schema`; refuses the rest. */
export const authBoundary: Linter.Config;

/**
 * Forbids session-level SQL state (SET <setting>, SET ROLE, set_config(..., false)). With
 * `allowSetConfig: false` it forbids `set_config(` entirely; `true` is for the one file that sets the tenant.
 */
export function sqlGuard(options: { allowSetConfig: boolean }): Linter.Config;
