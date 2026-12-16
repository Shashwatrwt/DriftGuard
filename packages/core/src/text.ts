import { z } from 'zod';

// Under the `u` flag a lone surrogate matches \p{Surrogate}; a valid pair is one astral code point and does not.
const LONE_SURROGATE = /\p{Surrogate}/u;

/**
 * True when the string can be stored and returned unchanged by PostgreSQL `text` and `jsonb`: well-formed
 * UTF-16 (no lone surrogate) and no NUL. Probed against Postgres 17 (M1b-2a): NUL is rejected by `text` (22021)
 * and `jsonb` (22P05); a lone surrogate is rejected by `jsonb` (22P02) and SILENTLY replaced by U+FFFD in
 * `text`, so the stored value would differ from the value that was hashed. Both are refused at the boundary.
 */
export function isCleanText(value: string): boolean {
  return !value.includes('\u0000') && !LONE_SURROGATE.test(value);
}

/** A string that passes `isCleanText`. Chain `.min()` / `.max()` as with `z.string()`. */
export const cleanText = z
  .string()
  .refine(isCleanText, 'must be well-formed text without NUL characters');
