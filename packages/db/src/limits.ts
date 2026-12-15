/**
 * Tunable limits (ADR 0005). Changing one is a code change plus a note there.
 */
export const MAX_REPEATS = 1000;
/**
 * Bounds the manifest one createRun materialises in memory (cases x repeats). Provisional: revisit after
 * M1b-2 measures createRun time at this size (ADR 0005).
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
