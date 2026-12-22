# ADR 0017: one door to tenant data (`withMember`), a total permission matrix, a route registry

Status: **proposed** (M2b-2a delivers the matrix and `withMember`; M2b-2b/2c complete and then accept it). Spec: `docs/M2_SPEC.md` §2 T1, T2,
T4, T12, T13, §4.1-4.5, I1-I5, D-M2-9, N01, N03, N07, N10-N12, N17. Evidence: `docs/results/m2b2-a-*`.

## Context

M1 isolates tenants (RLS) but cannot tell whether the **caller** may act in an org. `driftguard_app` serves every org role, so RLS alone lets any
signed-in user who supplies an org id read that org. M2 needs one place where "this user, this org, this action" is decided, from the database, on
every request, and that cannot be bypassed by forgetting a middleware.

## Decisions

### Delivered in M2b-2a

1. **`withMember({ userId, orgId, action }, fn)`** is a method of `Database` (`packages/db/src/tenant/with-member.ts`). One transaction:
   malformed `orgId` gives `NotFoundError`; the caller's **active** membership is read now, in that transaction (I1); no row gives `NotFoundError`
   (a stranger's org, an unknown org and a removed member are the same error, T10); `can(role, action)` false gives `ForbiddenError` and `fn` is
   not run; only then are the repositories built and `fn` run (I3). `fn` receives `(repos, { role, actor, userId })`: facts, no write method.
2. **The permission matrix** is `PERMISSIONS: Record<Action, readonly OrgRole[]>` in `packages/core/src/permissions.ts`; a missing action does not
   compile (I2). `can()` is also deny-by-default at runtime (unknown action, prototype key, unknown role give `false`). The matrix test compares it with
   a **hand-written oracle** that never calls `can()`.
3. **Self-scoped actions** (`org:create`, and `me:read` for `GET /api/me`, which the spec's matrix did not name) are matrix rows with no roles.
   `withMember`'s `action` is typed `OrgAction` (`Exclude<Action, SelfAction>`), so a self action cannot be passed to it.
4. **No new package export for `withTenantUser`.** `withMember` imports it from its sibling file; `set_config` stays only in `with-tenant.ts` (ESLint
   `sqlGuard` and the P6a source test still guard that). `public-api.test.ts` pins the surface: `Database` gains `withMember`, the package gains
   `ForbiddenError`, nothing else.
5. **`first_owner_guard` is INSERT-only** (ADR 0016), and the app role may `UPDATE memberships (role, removed_at, removed_by)`. Nothing in the
   database stops a role escalation by `UPDATE`. In M2b-2 no code path updates a role: the callback exposes no membership write (tested). The
   escalation rules (§4.4), the last-owner lock and N04 belong to the M2c repository and must cover **updates** as well as the insert.

### Planned for M2b-2b / 2c (written here so the ADR carries the whole slice; amended when built)

6. **`defineRoute` registry.** The only code that calls `app[method]` is `registerRoutes`; routes are mounted directly (no nested routers). Lint
   forbids raw `app.get/post/...`, `Router`, and any `.withTenant` access in `apps/api/src`; routes receive `ApiDatabase = Pick<Database,
'withMember' | 'createOrgWithOwner' | 'close'>`. The spec says "no `withTenant` **import**", but `withTenant` is a method of `Database`, not an
   importable symbol, so the gate is a lint selector plus the narrowed type (amendment A2, after probe P-B2).
7. **N10 enumerates the real stack** (probe U6 first) and compares it with `ROUTES`; infrastructure layers carry an `infra()` tag; a canary proves
   the check bites.
8. **Owner decisions for this slice.** Audit actions `org.updated`, `project.created`, `project.updated` plus a forward-only migration (2c, with the
   code that emits them). Idempotency keys for `POST /api/orgs` and `POST /api/orgs/:orgId/projects` are **deferred to M3**: a retry hits the unique
   slug constraint and returns 409. Cost: a client whose first response was lost cannot tell the existing org is its own.
9. **Owner amendments of 2026-12-22 (to implement in 2b/2c):**
   - **N01 mixed-id IDOR case**, generated from the `ROUTES` fixtures: a member of org A requesting, under `/api/orgs/A/...`, a child id that
     belongs to org B must get a 404 **identical** to a nonexistent child id (status, body shape, headers apart from the request id).
   - **Generated CSRF suite** over every non-GET route in `ROUTES` (cross-origin, missing origin, `text/plain`: 403 and no write).
   - **Request body schemas use `.strict()`**: unknown fields (including `orgId`, `id`, `ownerId`) are rejected.
   - **Self-scoped mutating routes declare their audit action too** (`POST /api/orgs` declares `org.created`), so the rule "a non-GET route declares
     an audit action" has no exceptions.
   - 2b is re-planned before it starts and is split again if it would exceed about 20 files.

## Rejected alternatives

- **Express middleware attaching `req.org` / `req.role`.** Ambient authorisation: forgettable per route, and the role would live on the request
  across awaits (stale within a request, easy to cache by accident).
- **Per-route `requireRole('admin')` middleware.** Many places to forget, and it cannot guard repository access, only the route.
- **Role or org in the session, cookie or JWT.** Violates I1: a removal would not take effect until the token expires.
- **A policy library (for example CASL).** A new dependency with runtime-defined rules and no compile-time totality; the matrix is 24 rows.
- **Better Auth organisation plugin.** Already rejected in D-M2-1 (its tables are global, outside RLS).
- **Reading the membership with a SQL function or a `SECURITY DEFINER` helper.** Not needed: under FORCE RLS with `app.org_id` set, the plain query
  sees only that org's rows.

## Consequences and limits

- One extra membership query per authenticated org request (not measured). Nothing is cached, by design.
- A request already in flight when a removal commits may finish (READ COMMITTED, one transaction per request; spec §4.2).
- The database does not enforce roles: a viewer's read-only status is API-enforced only (spec §4.5).
- A fail-open `can` or a skipped membership read is caught by the tests, shown by nine recorded sabotages (S8 is the compiler rejecting a matrix with a missing row) (`docs/results/m2b2-a-sabotage.md`).
