import type { z } from 'zod';

import {
  ConflictError,
  ConstraintViolationError,
  NotFoundError,
  OrgBusyError,
  RepoError,
  ValidationError,
} from '../errors.js';

/** Validates untrusted input at the repository boundary. The message names paths, never echoes the value. */
export function parse<S extends z.ZodType>(schema: S, value: unknown): z.output<S> {
  const result = schema.safeParse(value);
  if (!result.success) {
    const summary = result.error.issues
      .map((i) => `${i.path.map(String).join('.') || '(root)'}: ${i.message}`)
      .join('; ');
    throw new ValidationError(`invalid input: ${summary}`, result.error.issues);
  }
  return result.data;
}

interface PgLike {
  code?: unknown;
  constraint?: unknown;
}

/** Finds the Postgres error under Drizzle's wrapper (it puts the driver error in `cause`). */
function pgErrorOf(error: unknown): { code: string; constraint: string | undefined } | null {
  let e: unknown = error;
  for (let depth = 0; depth < 5 && e instanceof Error; depth++) {
    const { code, constraint } = e as PgLike;
    if (typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)) {
      return { code, constraint: typeof constraint === 'string' ? constraint : undefined };
    }
    e = e.cause;
  }
  return null;
}

/**
 * Runs a repository operation and maps the database errors callers can act on to typed errors:
 * 23505 unique -> ConflictError, 23503 missing parent (composite FK) -> NotFoundError, 23514 CHECK ->
 * ConstraintViolationError, 55P03 lock timeout -> OrgBusyError. Anything else (including 42501 privilege/RLS and trigger errors) is rethrown as is.
 * The transaction is already aborted at that point; `withTenant` rolls it back.
 */
export async function guard<T>(operation: () => Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof RepoError) throw error;
    const pg = pgErrorOf(error);
    if (pg === null) throw error;
    switch (pg.code) {
      case '23505':
        throw new ConflictError('a row with the same unique key already exists', pg.constraint);
      case '23503':
        throw new NotFoundError('referenced row', pg.constraint);
      case '23514':
        throw new ConstraintViolationError(
          'a database CHECK constraint rejected the row',
          pg.constraint,
        );
      case '55P03':
        // lock_not_available: only the per-org membership lock sets a lock_timeout (with-tenant.ts).
        throw new OrgBusyError();
      default:
        throw error;
    }
  }
}
