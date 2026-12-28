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

/**
 * The caller is a member of the org but their role does not hold the action (M2 spec §4.1 step 4). Carries the
 * action name only: never the role, the org or any row, so the message is safe to log.
 */
export class ForbiddenError extends RepoError {
  readonly code = 'forbidden';
  constructor(readonly action: string) {
    super(`not permitted: ${action}`);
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

/** A CHECK constraint rejected the write (SQLSTATE 23514), e.g. the 1.5 MiB jsonb text backstop. */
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

/**
 * The run's current status does not allow the requested transition (including "already in that state").
 * `concurrent` is true when the transition was legal from the status the caller read, but another transaction
 * changed the status before this one's compare-and-set; `from` is then the status found afterwards.
 */
export class IllegalTransitionError extends RepoError {
  readonly code = 'illegal_transition';
  constructor(
    readonly from: string,
    readonly to: string,
    readonly concurrent = false,
  ) {
    super(
      concurrent
        ? `run was changed concurrently: it is now ${from}, so the transition to ${to} was not applied`
        : `run cannot go from ${from} to ${to}`,
    );
  }
}

/** The sealed-manifest or completion invariant (spec §3.3.4) does not hold, so the transition was refused. */
export class ManifestInvariantError extends RepoError {
  readonly code = 'manifest_invariant';
  constructor(
    readonly reason: 'manifest_count' | 'manifest_shape' | 'attempts_not_terminal',
    message: string,
  ) {
    super(message);
  }
}

/**
 * The change would leave the org without an active owner (M2 spec §4.4 invariant T3). Raised after the change was
 * applied inside the transaction; the transaction rolls back, so nothing is written. Carries no ids.
 */
export class LastOwnerError extends RepoError {
  readonly code = 'last_owner';
  constructor() {
    super('an organisation must keep at least one active owner');
  }
}

/**
 * Granting or revoking owner needs a session created recently (spec §4.3, owner decision: revoking is gated too). Only
 * raised for a caller who would otherwise be allowed, so it never tells a lower role that re-authenticating would help.
 */
export class FreshSessionRequiredError extends RepoError {
  readonly code = 'reauth_required';
  constructor() {
    super('this change needs a recent sign-in');
  }
}

/**
 * The per-org membership lock was not obtained within `lock_timeout` (SQLSTATE 55P03). Nothing was changed; the caller
 * may retry. The HTTP mapping (503 `org_busy`) is M2c-3.
 */
export class OrgBusyError extends RepoError {
  readonly code = 'org_busy';
  constructor() {
    super('another membership change on this organisation is in progress');
  }
}
