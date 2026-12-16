/**
 * Narrowing without `!` or `as`: the repo bans non-null assertions, and the style rule rewrites `as T` into one.
 * Throws if a value that the bench's own logic guarantees is missing.
 */
export function must<T>(value: T | undefined, what = 'value'): T {
  if (value === undefined) throw new Error(`bench: missing ${what}`);
  return value;
}
