/**
 * Exhaustiveness guard: the compiler rejects a call whose argument is not `never`,
 * and at runtime an unexpected value (e.g. from untrusted input) fails loudly.
 */
export function assertNever(value: never, message?: string): never {
  throw new Error(message ?? `Unexpected value: ${JSON.stringify(value)}`);
}
