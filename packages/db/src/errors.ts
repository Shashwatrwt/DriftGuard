import type { ZodError } from 'zod';

/** Base class of every error the repository layer throws on purpose. `code` is stable and safe to switch on. */
export abstract class RepoError extends Error {
  abstract readonly code: string;
}

/** The row does not exist for this tenant. Another tenant's row is indistinguishable from a missing one (RLS). */
export class NotFoundError extends RepoError {
  readonly code = 'not_found';
  constructor(
    readonly entity: string,
    detail?: string,
  ) {
    super(detail === undefined ? `${entity} not found` : `${entity} not found: ${detail}`);
  }
}

/** A unique constraint rejected the write (SQLSTATE 23505). */
export class ConflictError extends RepoError {
  readonly code = 'conflict';
  constructor(
    message: string,
    readonly constraint?: string,
  ) {
    super(message);
  }
}

/** A CHECK constraint rejected the write (SQLSTATE 23514), e.g. the 1 MiB jsonb limit. */
export class ConstraintViolationError extends RepoError {
  readonly code = 'constraint_violation';
  constructor(
    message: string,
    readonly constraint?: string,
  ) {
    super(message);
  }
}

/** Boundary input failed Zod validation. */
export class ValidationError extends RepoError {
  readonly code = 'validation';
  constructor(
    message: string,
    readonly issues: ZodError['issues'] = [],
  ) {
    super(message);
  }
}

/** Same-project rules (spec §8.5): R1 run/dataset, R2 run/agent, R3 case/dataset. */
export class ProjectMismatchError extends RepoError {
  readonly code = 'project_mismatch';
  constructor(
    readonly rule: 'R1' | 'R2' | 'R3',
    message: string,
  ) {
    super(`${rule}: ${message}`);
  }
}

/** An idempotency key was reused with a different request (different request_hash). */
export class IdempotencyConflictError extends RepoError {
  readonly code = 'idempotency_conflict';
  constructor(readonly idempotencyKey: string) {
    super('idempotency key was already used with a different request');
  }
}

/** The resolved case set is empty, so there is nothing to pin. */
export class EmptyManifestError extends RepoError {
  readonly code = 'empty_manifest';
  constructor() {
    super('the run would contain no cases');
  }
}
