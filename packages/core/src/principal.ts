import { assertNever } from './never.js';

/**
 * Who is calling, and nothing else (M2 spec §4.1 step 1, invariant I1). There is deliberately no role, no org
 * and no membership here: authorisation is re-derived from the database on every request, so anything cached
 * on the principal could go stale. M7 adds `{ kind: 'token', ... }`; every `switch` on `kind` must stay
 * exhaustive (`assertNever`) so adding the variant fails the build until each caller handles it.
 */
export interface UserPrincipal {
  readonly kind: 'user';
  readonly userId: string;
  readonly sessionId: string;
  readonly emailVerified: boolean;
  readonly sessionCreatedAt: Date;
}

export type Principal = UserPrincipal;

/** The actor string stored in `runs.created_by` and audit rows (`user:<uuid>`; M7 adds `token:<id>`). */
export function actorOf(principal: Principal): string {
  // Switch on the literal, not the object: with a single variant TypeScript does not narrow the object in
  // `default`, but it does narrow the literal, so adding `'token'` makes `assertNever(kind)` fail to compile.
  const kind = principal.kind;
  switch (kind) {
    // With one variant this comparison is "always true"; the switch exists so that M7's `token` variant fails
    // to compile at `assertNever(kind)` until every caller handles it.
    // eslint-disable-next-line @typescript-eslint/no-unnecessary-condition
    case 'user':
      return `user:${principal.userId}`;
    default:
      return assertNever(kind);
  }
}
