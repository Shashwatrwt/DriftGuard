// The ONLY entry point of @driftguard/db (package.json `exports`). No raw client, pool, transaction or
// schema is exported: apps reach the database through `createDatabase().withTenant(orgId, repos => ...)`.
export { createDatabase } from './database.js';
export type { Database, DatabaseOptions } from './database.js';
export type { CreateOrgWithOwnerResult } from './org/create-org-with-owner.js';
export type { WithMemberInput } from './tenant/with-member.js';
export {
  ConflictError,
  ConstraintViolationError,
  EmptyManifestError,
  ForbiddenError,
  FreshSessionRequiredError,
  IdempotencyConflictError,
  IllegalTransitionError,
  LastOwnerError,
  ManifestInvariantError,
  NotFoundError,
  OrgBusyError,
  ProjectMismatchError,
  RepoError,
  ValidationError,
} from './errors.js';
export type * from './repo/types.js';
