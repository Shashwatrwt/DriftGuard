# ADR 0017: one door to tenant data (`withMember`), a total permission matrix, a route registry

Status: **proposed** (M2b-2a delivered the matrix and `withMember`; M2b-2b is delivered in three parts: 2b-1 registry and identity, 2b-2 org read and
the generated tenant suites, 2b-3 org creation; 2c finishes and accepts it). Spec: `docs/M2_SPEC.md` §2 T1, T2, T4, T12, T13, §4.1-4.5, I1-I5, D-M2-9,
N01, N03, N07, N10-N12, N15, N17. Evidence: `docs/results/m2b2-a-*`, `docs/results/m2b2-b-1-*`, `docs/results/m2b2-b-2-*`.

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

### Delivered in M2b-2b-1 (registry, authentication pipeline, `GET /api/me`)

6. **`defineRoute` and `registerRoutes`** (`apps/api/src/http/define-route.ts`). A declaration is `{ method, path, scope: 'self' | 'org', action, body?,
audit?, params?, run }`. There is **no `public` scope**: M2 has no unauthenticated route of ours, so N11's declared-public list is empty.
   Definition-time rules (each unit-tested, each sabotaged): the path matches `^/api(/[a-z0-9-]+|/:[A-Za-z]+)+$` (no wildcard, regex or optional
   segment, so the enumerator compares paths exactly); the action exists in `PERMISSIONS`; a `GET` declares a `:read` action, no body and no audit
   (I5); **every non-`GET` declares an audit action in every scope, self included**, and a body schema; an org route lives under `/api/orgs/:orgId`, its
   action is held by some role, and every extra path parameter has a declared fixture kind; a self route has no path parameter; the body schema is a
   strict object (probed by behaviour: a key it does not know must produce `unrecognized_keys`); a duplicate `(method, path)` is refused when the
   table is built. `registerRoutes` is the only code that calls `app.get/post/patch/delete`; each route is one handler mounted directly on the app
   (no nested routers) and tagged with its declaration.
7. **Pipeline.** Authenticate (`resolvePrincipal`; no principal gives a fixed 401 and nothing else runs; a failing lookup is a 500, never a pass) ->
   the declaration's own execution -> the response is written **after** `withMember` has returned, from the value it returned. For an org route the
   execution is `db.withMember({ userId, orgId, action })` with the org id taken **from the path only**, and the strict body parse runs **inside**
   the callback, after membership and `can()`: a denied caller gets 403 whatever the body (§4.1 step 5). A parse failure throws `ValidationError`, which
   rolls the transaction back. Errors map to fixed bodies (`mapRepoError`): `NotFoundError` 404 `not_found` (identical to an unknown path),
   `ForbiddenError` 403 `forbidden`, `ValidationError` 400 `invalid_body`, `ConflictError` 409 `conflict` (2b-3 narrows it to `slug_taken`),
   unauthenticated 401 `unauthenticated`; everything else is the existing fixed 500. Nothing from an error (message, entity, issues) reaches the response.
8. **Three layers keep `withTenant` out of reach.** TYPE: routes receive `ApiDatabase = Pick<Database, 'withMember' | 'createOrgWithOwner'>`.
   RUNTIME: `toApiDatabase` in `compose.ts` builds a **new object** with exactly those two methods, so a cast finds `undefined` (N10 asserts the keys).
   SYNTAX: lint (`apps/api/eslint.config.mjs`) forbids, in `src/**`, calls of `get/post/put/patch/delete/all/head/options/use/route` on `app`, `router`,
   `server` or `api`; `express.Router` and `Router()`; and the name `withTenant` as a member, a computed member, a destructured key or an import.
   Only `src/app.ts` and `src/http/define-route.ts` may mount. The spec says "`no-restricted-imports`", but `withTenant` is a method of `Database`, not an
   importable symbol, so the real gate is these selectors plus the two layers above (amendment A2, proposed). Probe P-B2: before the change all three
   forbidden patterns passed lint with zero messages; after it each fails with an N12 message.
   **Flat-config trap.** A later config object that sets `no-restricted-syntax` _replaces_ the options of an earlier one. A naive N12 block would silently
   drop the base boundary selectors (dynamic `import('pg')`, `require`, Better Auth). The block therefore re-lists `appBoundary`'s own selectors, and
   `test/unit/n12-lint.test.ts` resolves ESLint's **real merged configuration** per file class and proves they still fire (sabotage S11 shows the test
   fails if they are dropped).
9. **The live stack, in this exact order** (read from `app.ts`, observed by probe U6, asserted by N10; the enumerator fails on any deviation):

   | #   | Layer                  | Notes                                                                                    |
   | --- | ---------------------- | ---------------------------------------------------------------------------------------- |
   | 1   | `requestId`            | server-generated                                                                         |
   | 2   | `clientIp`             | overwrites the client-IP header                                                          |
   | 3   | `requestLogger`        |                                                                                          |
   | 4   | `ALL /api/auth/*splat` | **one route layer** whose own handler chain is `[authAllowlist, csrfGuard, authHandler]` |
   | 5   | `jsonBody`             | `express.json`, 100 kB, after the auth mount so Better Auth reads its own raw body       |
   | 6   | `csrfGuard`            | the same guard again, for everything of ours                                             |
   | 7.. | the registry routes    | in `ROUTES` order                                                                        |
   | n-1 | `notFound`             |                                                                                          |
   | n   | `errorHandler`         |                                                                                          |

   The CSRF guard therefore **covers `/api/auth/*`**: it runs inside layer 4, after the allowlist and before Better Auth, even though layer 4 sits before
   `express.json()`. N10 asserts that inner chain by handler identity; sabotage S14 (guard removed from the chain) fails N10 and 7 of 12 of the
   **unchanged** M2a-3 N13 tests. Consequences of this order, derived from the code and **not yet exercised** (2b-1 ships no write route; probe P-B4 and the
   generated CSRF suite in 2b-3 will): a cross-site write to one of our routes is refused 403 by layer 6 **before** authentication (so 403 can precede
   401); a malformed JSON body is refused 400 by layer 5 before both. Recorded, not restructured.

10. **N10 enumerates the real stack.** `apps/api/test/support/route-enumerator.ts` walks `app.router.stack`. Probe U6 (Express 5.3.0) fixed the shape it
    relies on: `app.router` and each `layer.handle` are functions carrying properties; a layer has `handle, matchers, name, rawPath, route, slash`; for
    `app.use(fn)` the layer's `handle` **is our function** (a Symbol tag survives), but for a route layer `handle` is Express's own and our handlers sit in
    `route.stack[i].handle`; `app.all` produces a route whose `methods` map holds every method Node knows and whose `route.stack` repeats the chain once per
    method (35 x handlers), so the chain is taken as the distinct handlers by identity; a nested router is one non-route layer whose `handle` carries its own
    `stack`. Each layer is classified as a registry route (tagged handler whose declaration is in `ROUTES` **by identity**, same method and path), the
    external auth mount, an `infra()` layer with an allowlisted name (`INFRA_NAMES`), or **unclassified** (a nested router is a failure, not something to
    recurse into). Fails: (a) a live route not in `ROUTES` or not declared through `defineRoute`; (b) a `ROUTES` entry with no live route; (c) an
    unclassified layer or a wrong auth-mount chain; (d) no registry route at all (vacuity); and any order deviation. Canaries (a raw `app.get`, a raw
    route on the same method and path as a registry route, `app.use(Router())`, an untagged `app.use`, a layer tagged outside the allowlist, a registry
    list missing a live route, a registry list with a ghost entry, a route mounted through the test-only seam, a hand-built stack without or with a
    misordered CSRF guard) prove each failure mode is reachable. The check is Docker-free: pools connect lazily (probe P-B6).
11. **`mountRoutes` stays as a test-only raw seam** (three M2a-3 tests use it). Production wiring never passes it, and N10 would report anything mounted
    through it as an untagged route.

### Delivered in M2b-2b-2 (org read route, generated tenant suites, probes P-B3 and P-B5)

14. **`GET /api/orgs/:orgId`** (`apps/api/src/routes/org.ts`): scope `org`, action `org:read`, answers `{ org: { id, slug, name, createdAt }, role }`,
    built field by field (a column added to `orgs` later is not published by accident). `role` is the membership's, from `withMember`; an org row
    that is missing is the same `NotFoundError` as any other (unreachable in practice: a membership implies the row).
15. **Test-only probe routes** (`apps/api/test/support/probe-routes.ts`): `GET` and `PATCH /api/orgs/:orgId/probe-projects/:projectId`, built with the
    real `defineRoute` and mounted with the real `registerRoutes` through the raw test seam (`stack.ts` option `probeRoutes`, lazy dependencies because
    the seam runs inside `createApp`). They exist so that, before 2c, the **denied** branch of N03 (a route only owner and admin hold) and the
    **mixed-id** branch of N01 (on a `GET` and on a write verb) are not vacuous. Both look the project up with `repos.projects.get(id)` and throw
    `NotFoundError` when it is not in this org; the `PATCH` writes nothing. Sabotage S9 (lookup removed) fails exactly the write-verb mixed-id case.
    **N10 proves production has none**: not in `ROUTES` by identity, not live, no probe path, a canary that mounts them through the seam and is reported,
    and a static scan of `apps/api/src` for the probe names and for imports from `test/`. Sabotage S7 fails all three of those tests.
16. **Generated suites** (`test/support/route-cases.ts`, `actors.ts`): org A and org B with one user per role, every user created through the real
    sign-up, mailed verification, sign-in flow from an own loopback address. Org and first owner come from `createOrgWithOwner`, the other memberships
    from the owner-role helper `seedMemberByUrl`, the project fixture from `withMember` (named harness exceptions: no route creates an org until 2b-3 or
    adds a member until 2c). Cases are generated from the route table and its fixture kinds (`fillPath` refuses a kind with no id; a non-GET route with no
    entry in `VALID_BODIES` throws, so a route added in 2c cannot be skipped). Every suite asserts its case list is non-empty and that each branch it
    claims (denied, allowed, mixed-id on a GET, mixed-id on a write verb, both directions between the orgs) exists.
    - **N01**: foreign org, malformed org id, mixed-id, unauthenticated; every 404 is compared with the 404 for an id that exists nowhere
      (`sameResponse`: status, body with the request id masked, every header except `x-request-id`, `date` and `etag`); own-org control checks
      `org.id` and `role`; owner-role snapshot of every tenant table plus `auth_users`, `auth_accounts`, `auth_verifications`: no writes.
    - **N03 over HTTP**: a hand-written oracle table (never `can()`, never `PERMISSIONS`); denied: exactly 403 with an invalid and with a valid body;
      allowed: never 401/403/404, an invalid body on a write is 400, a valid body reaches the handler (200).
    - **N15 org probing**: non-member, unknown, malformed and unknown-sub-path are identical (P-B5 below). **N17**: five header names and three query
      forms naming the other org change nothing, in both directions. **Path variants**: trailing slash and upper-case fixed segments behave as the
      canonical paths (observed, not assumed).
17. **P-B3 finding** (`docs/results/m2b2-b-2-probes.md`): on Better Auth 1.7.31, `resolvePrincipal` writes `auth_sessions` (new `expires_at` and
    `updated_at`) from **our** `GET /api/me` and `GET /api/orgs/:orgId` when the session is older than `updateAge`; a fresh session is untouched. Our
    responses carry no `Set-Cookie`, so the new expiry reaches the database and not the browser. Both the per-call `disableRefresh` query and the option
    `session.disableSessionRefresh` make `getSession` read-only, and the session still authenticates. Spec I5 ("no route of ours is exempt") is therefore
    not true of the session table as worded. Rewording it, or disabling the refresh and losing the sliding expiry of spec §5.1, is the owner's decision
    (amendment A4, proposed, not written here). The N01 snapshot leaves `auth_sessions` out for this reason.
    **Resolved by item 19** (the owner chose to fix the code; the snapshots now include `auth_sessions`).
18. **P-B5 finding**: unknown org and non-member org (and a malformed id, and an unknown sub-path) answer with the same status, the same body and the same
    headers apart from `x-request-id`, `date` and `etag`; the ETag differs only because Express derives it from a body that contains the request id.
19. **Our routes do not slide the session (fix of the P-B3 finding; branch `fix/session-read-only`; evidence `docs/results/session-read-only-*`).**
    `resolvePrincipal` calls `getSession` with the per-call query `disableRefresh`, so spec I5 stays true for our routes on a live session, fresh or
    past `updateAge`; the session still authenticates. The global `session.disableSessionRefresh` is **not** set, because Better Auth's own
    `GET /api/auth/get-session` must still slide (the one documented exception to I5, with `verify-email`). Reasoning: the database expiry slid while
    our responses carried no `Set-Cookie`, so the cookie lifetime never changed and the write only extended the window of a copied cookie. Clients that
    only call our API and never `get-session` therefore get an absolute lifetime of `expiresIn` (7 d from sign-in); a client that calls `get-session`
    renews it. Rejected: rewording I5 (it would have excused a write that gives the user nothing), and the global option (it would silently end
    sliding for the endpoint that does deliver a renewed cookie). **A write remains and is pinned by a test, not hidden:** a cookie whose session has
    already expired makes `getSession` delete that dead row (`disableRefresh` is checked after that branch in 1.7.31). It deletes only the presented
    row and the response is indistinguishable from no cookie (same 401 and body, no `Set-Cookie`). It concerns dead sessions only, so the no-writes
    snapshots (N01, N03, N17, path variants) cover live sessions and now include `auth_sessions`. Cookie cache is off (I1); its own refresh branch
    ignores `disableRefresh`, so enabling it later would reopen a (cookie-only) refresh path that this flag does not cover.
    Consequence: a client that never calls GET /api/auth/get-session now has an absolute 7-day session, because only that endpoint sends a renewed cookie. M6: the web app must call get-session (or Better Auth's useSession) so the cookie slides. M7: the CLI/Action should authenticate with API tokens, not a stored session cookie.

### Planned for M2b-2b-3 and 2c (written here so the ADR carries the whole slice; amended when built)

12. **Owner decisions for this slice.** Audit actions `org.updated`, `project.created`, `project.updated` plus a forward-only migration (2c, with the
    code that emits them). Idempotency keys for `POST /api/orgs` and `POST /api/orgs/:orgId/projects` are **deferred to M3** (see "Deviations").
13. **Owner amendments of 2026-12-22 (to implement in 2b-2, 2b-3 and 2c):**
    - **N01 mixed-id IDOR case**, generated from the `ROUTES` fixtures: a member of org A requesting, under `/api/orgs/A/...`, a child id that
      belongs to org B must get a 404 **identical** to a nonexistent child id (status, body shape, headers apart from the request id). Delivered in
      2b-2 against the test-only probe routes (item 15); **2c must run it against the real project routes** (a route with a child fixture and a
      `VALID_BODIES` entry is picked up by the generator automatically).
    - **Generated CSRF suite** over every non-GET route in `ROUTES` (cross-origin, missing origin, `text/plain`: 403 and no write). (2b-3)
    - **Request body schemas use `.strict()`**: unknown fields (including `orgId`, `id`, `ownerId`) are rejected. Definition-time check delivered in
      2b-1 (item 6); it proves the **top level only**. A per-schema unknown-key test, **including nested keys**, is required for every real body
      schema when it is added (2b-3 `POST /api/orgs`, 2c project routes).
    - **Self-scoped mutating routes declare their audit action too** (`POST /api/orgs` declares `org.created`), enforced by item 6 with no exception.
    - 2b was re-planned and split because it would have exceeded about 20 files.

## Rejected alternatives

- **Express middleware attaching `req.org` / `req.role`.** Ambient authorisation: forgettable per route, and the role would live on the request
  across awaits (stale within a request, easy to cache by accident).
- **Per-route `requireRole('admin')` middleware.** Many places to forget, and it cannot guard repository access, only the route.
- **Role or org in the session, cookie or JWT.** Violates I1: a removal would not take effect until the token expires.
- **A policy library (for example CASL).** A new dependency with runtime-defined rules and no compile-time totality; the matrix is 24 rows.
- **Better Auth organisation plugin.** Already rejected in D-M2-1 (its tables are global, outside RLS).
- **Reading the membership with a SQL function or a `SECURITY DEFINER` helper.** Not needed: under FORCE RLS with `app.org_id` set, the plain query
  sees only that org's rows.
- **A registry-only completeness check.** A registry that is the only input of its own check passes vacuously; N10 reads the live Express stack instead.
- **Nested routers.** Their routes are invisible to a walk that does not recurse, and recursing would mean reading mount prefixes from private layer
  fields (how was not investigated, U6); a nested router is therefore a failure.
- **Validating the body before authorisation.** Simpler, but a denied caller would learn the schema from the 400.

## Consequences and limits

- One extra membership query per authenticated org request (not measured). Nothing is cached, by design.
- A request already in flight when a removal commits may finish (READ COMMITTED, one transaction per request; spec §4.2).
- The database does not enforce roles: a viewer's read-only status is API-enforced only (spec §4.5).
- A fail-open `can` or a skipped membership read is caught by the tests, shown by nine recorded sabotages (S8 is the compiler rejecting a matrix with a missing row) (`docs/results/m2b2-a-sabotage.md`).
- The strict body parse runs inside the transaction, so a request body of up to 100 kB is parsed while a connection is held (bounded by the body limit).
- N10 depends on Express's private router fields. A version bump that moves them makes the vacuity check (d) or a canary fail loudly; it does not fail
  silently.

## Not established, and deviations

**Deviation from `CLAUDE.md`** ("mutating endpoints that can be retried accept idempotency keys"): idempotency keys for `POST /api/orgs` and project
creation are **deferred to M3** (owner decision of 2026-12-22). A retry hits the unique slug constraint and returns 409. Cost: a client whose first
response was lost cannot tell the existing org is its own. The 409 on `POST /api/orgs` is an intentional slug-existence oracle (spec T10, ADR 0007)
and must reveal only "slug taken".

Not established as of M2b-2b-1 (`docs/results/m2b2-b-1-*`):

- **Nested body strictness.** The definition-time check probes the top level only; a strict object with a loose child is accepted (pinned by a test).
  Each real body schema needs its own unknown-key test with nested keys (2b-3, 2c).
- **N12 is syntactic.** `const a = app; a.get(...)` and `this.app.get(...)` are not seen by lint; only N10 catches them.
- **The response-after-commit ordering** is tested with a gated fake database; no targeted sabotage was run for it.
- **P-B6 is one observation** (300 ms with closed-port URLs, no pool error); it shows pools connect lazily on this version, not that they never will.
- Malformed-JSON-before-authentication (layer order) and timing equality of 404 responses are not asserted.

Not established as of M2b-2b-2 (`docs/results/m2b2-b-2-*`):

- **Mixed-id on a real project route.** It was exercised only through the test-only probe routes. Sabotage S5a shows which layer carries it: with the
  repository's `org_id` filter removed the test still passes (RLS holds); it fails only when RLS is also disabled (S5b).
- **The removed-member case and body-borne org ids** (N07, N17 body variant) need member routes and a real body schema: 2c.
- **N01, N03, N17 and the path variants use fresh sessions.** Superseded by item 19: our routes no longer slide a session, and the snapshots include
  `auth_sessions`. Still not tested: any browser behaviour of the session cookie (no browser was used).
- **The N15 header comparison masks `x-request-id`, `date` and `etag`.** A difference hidden in one of those three would not be seen. Timing equality is not asserted.
- **The sabotage S2 proof is assertion-level for N01 and N03 only**; N15 failed in actor setup under it.
- **Upper-case ids and doubled slashes** in paths were not tried.
- The generated suites depend on the `VALID_BODIES` map being kept in step by hand; a missing entry fails, a wrong one is only caught by the allowed-write control.
