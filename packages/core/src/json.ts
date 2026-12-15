export type JsonValue =
  null | boolean | number | string | JsonValue[] | { [key: string]: JsonValue };

/** Boundary limits for untrusted JSON (spec §2.6). Tunable; recorded in ADR 0005. */
export const MAX_JSON_DEPTH = 64;
export const MAX_JSON_BYTES = 1_048_576;
