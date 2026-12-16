export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Boundary limits for untrusted JSON (spec §2.6). Tunable; recorded in ADR 0005. */
export const MAX_JSON_DEPTH = 64;
/** Policy limit: bytes of canonical (compact) JSON. Checked at the repository boundary. */
export const MAX_JSON_BYTES = 1_048_576;
/**
 * Database backstop: bytes of `jsonb::text` (1.5 MiB). Postgres prints a space after every "," and ":" (at most
 * 1.5x the compact size) and prints numbers in full, without an exponent (1e300 is 301 bytes), so the compact
 * limit alone does not bound the text form. The boundary also checks this (`jsonbTextBytes`), so the CHECK in
 * the database can never refuse a value the boundary accepted. Derivation and probes: ADR 0005.
 */
export const MAX_JSONB_TEXT_BYTES = 1_572_864;
