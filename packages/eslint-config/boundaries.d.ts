import type { Linter } from 'eslint';

/** Forbids database drivers, the ORM and deep `@driftguard/db/*` imports. Apply everywhere except packages/db. */
export const appBoundary: Linter.Config;

/**
 * Forbids session-level SQL state (SET <setting>, SET ROLE, set_config(..., false)). With
 * `allowSetConfig: false` it forbids `set_config(` entirely; `true` is for the one file that sets the tenant.
 */
export function sqlGuard(options: { allowSetConfig: boolean }): Linter.Config;
