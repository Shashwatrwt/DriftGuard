/**
 * Tunable limits (ADR 0005). Changing one is a code change plus a note there.
 */
export const MAX_REPEATS = 1000;
/**
 * Bounds the manifest one createRun materialises in memory (cases x repeats). Measured at this size in
 * M1b-2b (ADR 0013): kept. The measurement is one laptop, so it is a floor on what was checked, not a
 * guarantee for slower hardware; revisit if a deployment's createRun wall time nears its own limit.
 */
export const MAX_PLANNED_ATTEMPTS = 100_000;

/** PostgreSQL protocol: the Bind message carries the parameter count as a 16-bit integer. */
export const PG_MAX_BIND_PARAMS = 65_535;
/** Columns we bind per run_attempts row: org_id, id, run_id, case_id, repeat_index, status. */
export const ATTEMPT_INSERT_COLUMNS = 6;
/** Fraction of the parameter limit one INSERT may use (margin for driver differences and future columns). */
export const BIND_PARAM_SAFETY = 0.5;

/** Rows per run_attempts INSERT: derived from columns per row, never above BIND_PARAM_SAFETY of the limit. */
export function attemptChunkRows(): number {
  return Math.floor((PG_MAX_BIND_PARAMS * BIND_PARAM_SAFETY) / ATTEMPT_INSERT_COLUMNS);
}

/**
 * How long a member mutation waits for the per-org membership lock before failing with OrgBusyError (M2c-2). A design
 * parameter, not measured under load. Overridable per database with `createDatabase(url, { memberLockTimeoutMs })`,
 * bounded by the two constants below.
 */
export const DEFAULT_MEMBER_LOCK_TIMEOUT_MS = 3000;
export const MIN_MEMBER_LOCK_TIMEOUT_MS = 1;
export const MAX_MEMBER_LOCK_TIMEOUT_MS = 60_000;
