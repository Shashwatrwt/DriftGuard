# ADR 0017: one door to tenant data (`withMember`), a total permission matrix, a route registry

Status: **accepted** (owner decision, 2026-12-29, after the M2 exit-criteria reconciliation in `docs/results/m2-spec-pass2-exit-criteria.md`, section 7,
which grades every criterion that depends on this ADR as met). M2b-2a delivered the matrix and `withMember`; M2b-2b was delivered in four parts: 2b-1
registry and identity, 2b-2 org read and the generated tenant suites, 2b-3a org creation with its per-user limiter, 2b-3b the generated CSRF suite, the
body-logging control and the malformed-JSON probe; 2c (M2c-1, M2c-2, M2c-3) finished it. Spec: `docs/M2_SPEC.md` §2 T1, T2, T4, T12, T13, T16, §4.1-4.5, §5.3, I1-I5, D-M2-9,
N01, N03, N07, N08, N10-N12, N15, N16, N17. Evidence: `docs/results/m2b2-a-*`, `docs/results/m2b2-b-1-*`, `docs/results/m2b2-b-2-*`,
`docs/results/m2b2-b-3a-*`, `docs/results/m2b2-b-3b-*`.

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
   `ForbiddenError` 403 `forbidden`, `ValidationError` 400 `invalid_body`, `ConflictError` 409 `conflict` (narrowed to `slug_taken` for the
   constraint `orgs_slug_unique` in 2b-3a, item 25), unauthenticated 401 `unauthenticated`; everything else is the existing fixed 500. Nothing from an error (message, entity, issues) reaches the response.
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
   **unchanged** M2a-3 N13 tests. Consequences of this order, **exercised in 2b-3b** (items 28 and 30): a cross-site write to one of our routes is refused 403
   by layer 6 **before** authentication (so 403 precedes 401, which spec §4.1's step order does not say: proposed amendment A13); a JSON body the parser
   refuses (malformed, top-level `null` or string, over 100 kB) is refused 400 or 413 by layer 5 before both, **even for a cross-site caller**
   (current behaviour, decision pending: A5/A13). Recorded, not restructured.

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

### Delivered in M2b-2b-3a (`POST /api/orgs`, per-user limiter; evidence `docs/results/m2b2-b-3a-*`)

20. **`POST /api/orgs`** (`apps/api/src/routes/org-create.ts`): scope `self`, action `org:create`, audit `org.created`, body
    `z.strictObject({ slug, name })`. The value rules stay in the db's `createOrgInput` (one source); its `ValidationError` is the same 400.
    Success is **201** `{ org: { id, slug, name }, role: 'owner' }`, built field by field. No `Location` header and no `createdAt`: `RouteResult`
    carries no headers and `createdAt` would change the db result. The org, the owner membership and the two audit events are written by
    `createOrgWithOwner` in one transaction (I4).
21. **`requireVerifiedEmail`** is a declaration flag, not a matrix row (I2; ADR 0016 item 8). The pipeline order for a self route is now:
    authenticate (401) -> verified email (403 `email_unverified`) -> limiter (429 `rate_limited`) -> strict body parse (400) -> handler. A 403 here
    describes only the caller's own account, so it reveals nothing about anyone else (T10). It is refused before any quota is spent and before the
    database is touched.
22. **The limiter** (`apps/api/src/http/rate-limit.ts`, hand-written, no dependency): a **sliding log**, 5 attempts per rolling hour per user,
    declared on the route as `rateLimit: { max: 5, windowMs: 3 600 000 }`. Sliding, not fixed: a fixed window lets 2 x max through around a boundary,
    and with max = 5 the log is five numbers per user, so the exactness is free; `Retry-After` is the exact whole seconds until the oldest counted
    attempt leaves. **What counts: every authenticated, verified attempt that reaches the handler, 400 and 409 included**, because the 409 is a
    slug-existence oracle (T10) and an oracle that only successes could spend would be unlimited. A **429 is not recorded**, so hammering does not
    extend the lockout. `attempt()` is `check()` then `record()` in one synchronous call, charged **before** the body is parsed and before any database
    work: two concurrent requests cannot both pass the check before either is charged. N16 sends 8 concurrent requests and gets exactly 5 x 201 and
    3 x 429; sabotage S8 (check before the handler, record after it) fails that assertion twice in two runs. Cost: a client that sends malformed
    bodies spends its own quota (5 per hour is a human-scale limit). Rejected: counting only 201 (leaves the oracle open), counting 201 and 409 only
    (needs a post-hoc charge, which is racy under concurrency), a fixed window, and the sliding-window counter (an approximation that buys nothing at
    max = 5). The spec (§5.3) says "Express-level memory limiter"; a per-user key exists only after authentication, which runs inside the route
    handler, so the limiter sits in the route pipeline (an Express layer before the routes would need a second authentication or a principal on
    `req`, rejected above as ambient authorisation). It adds no layer, so the N10 stack order does not change. The spec names Better Auth's
    `X-Retry-After` for sign-in; ours is the standard `Retry-After` and Better Auth's header is untouched (proposed amendment A9).
23. **Bounded memory and eviction.** The map holds at most `maxKeys` keys (default 10 000; injectable). A recorded hit re-inserts its key, so the
    insertion order is "least recently recorded first". When a **new** key arrives at the bound: (1) expired keys at the front are dropped (nothing is
    lost); (2) if the map is still full, the least recently recorded **live** key is dropped. `stats()` returns `{ size, expiredEvictions,
liveEvictions }`. A live eviction is a **fail-open for that one user** (their count restarts). It is not a useful amplification: to push one
    account out an attacker needs `maxKeys` other keys active inside the hour, and those keys are already worth 5 x `maxKeys` creations on their
    own. That argument stands on 5 x `maxKeys` alone; it does not rely on the cost of obtaining a verified account (a disposable address makes that
    cost weak). Owner decision 2026-12-24: LRU live eviction after expired keys. Rejected: failing closed when full (a flood of accounts would lock
    every new user out) and no bound. Tested at an injected bound of 3 (expired first, then least recently **recorded**; a denied attempt does not
    refresh a key; counters add up). The memory held is bounded by construction; its size was **not measured**.
24. **Clock and scope.** The default clock is `performance.now` (monotonic: a wall-clock step cannot stretch or shrink a window); `RouteDeps.now` and
    `AppDeps.now` inject one. `registerRoutes` builds **one limiter per declared route per app**, so there is no module-level state and each test
    stack starts empty. The state is **single-process**: N instances allow 5 x N per hour and a restart resets it. **Not established across
    instances** (M7: Redis).
25. **409 `slug_taken`.** `mapRepoError` consults a frozen `CONFLICT_CODES` (`orgs_slug_unique` -> `slug_taken`) with `Object.hasOwn`, so a
    prototype key cannot select a code; every other conflict stays `conflict`. The body is only `{"error":{"code","requestId"}}`. N08 asserts the
    **whole response text** equals `{"error":{"code":"slug_taken","requestId":"<the x-request-id header>"}}`, that neither the other org's id, its
    owner's id or email, its name, the slug nor the constraint name appears in the body or headers, and that a stranger and the slug's own owner get
    byte-equal answers. Sabotage S3 (the constraint name added to the body) fails those assertions.
26. **The generated suites and the new write route.** `VALID_BODIES` became `VALID_REQUESTS`: for each non-GET route a body factory (a fresh slug per
    call), the success status, the rows it must add per table and the audit events per action, written **by hand from the spec** (N08: one org, one
    owner membership, two audit rows; §3.4 and §7: `org.created` and `member.added`) before any run. N03's "no writes" became **exactly the declared
    writes**, by `===`: an undeclared table keeps its rows and md5, a declared one grows by exactly (declared x successful calls), and the per-action
    audit counts match. Sabotage S5 (one audit event removed) fails `audit_events: rows added: expected 8 to be 16`; S6 (an extra insert into
    `projects`, accepted by the app role) fails `projects: rows/md5 changed with no declared delta`; S7 (two orgs created per call) fails
    `orgs: rows added: expected 16 to be 8`, which a `>=` check would have passed. Path variants send a write self route an invalid body (400
    `invalid_body` is only produced by the route's own parse, so the handler was reached) instead of a valid one. N01, N10, N11, N15 and N17 needed no
    change and picked the new route up on their own.
27. **A 429 inside a generated suite is a failure.** The limiter counts attempts, and the generated suites send several requests per user to
    `POST /api/orgs`. (a) Each test stack has its own limiter (item 24). (b) `perform()`, the request helper of the generated suites, throws on any 429. (c) A unit test counts the requests per (user, rate-limited route) that N03 sends (2 of 5) and requires at most `max - 1`; path variants assert
    their own count (2 of 5) the same way. (d) A generated check over `ROUTES` requires every non-GET self route to declare `rateLimit`, with a negative
    control; sabotage S9 (the declaration removed from `org-create`) fails it on `expected [ 'POST /api/orgs' ] to deeply equal []`.

### Delivered in M2b-2b-3b (HTTP hardening suites; evidence `docs/results/m2b2-b-3b-*`)

28. **Generated CSRF suite** (`test/support/csrf-cases.ts`; unit `csrf-generated.test.ts`, integration `csrf-generated.test.ts`). Targets: every non-GET
    `ROUTES` entry and every non-GET Better Auth endpoint on the allowlist (4). Each target is sent with 13 refused variants (cross-origin; no Origin with
    cross-site, same-site or no Fetch Metadata; `Origin: null`; four near misses of the trusted origin: host prefix, other port, other scheme, userinfo
    form; `text/plain`, urlencoded, multipart and no Content-Type under the trusted origin), with and without a session. Bodies parse, so the result does not depend on the
    parser/guard order. Pinned: **403 with the byte-exact fixed envelope before authentication** (an unauthenticated cross-site write is 403, the same
    request from the trusted origin is 401); an owner-role snapshot of every tenant and identity table (and the mail count) is unchanged; **never charged**
    (eight cross-site `POST /api/orgs` with a valid session, then exactly five creations and a 429); same-origin requests pass. The negative control runs the same function
    against a registry mounted without the guard and must find violations. A Docker-free test-only row covers POST, PATCH and DELETE through fixture
    routes and PUT through a raw route (`HttpMethod` has no PUT, so the registry cannot hold one). **Observed, not asserted** (the spec is silent): a trusted
    `Origin` with `Sec-Fetch-Site: cross-site` passes the guard. Sabotages S1, S2, S6, S7 each fail a named assertion (notes file).
29. **N19 for create-org** (`n19-org-create-logs.test.ts`). A canary in the body of `POST /api/orgs` for a 201, two 400s, a 409 and a 429 appears in no log
    line. **Positive control:** a test-only route mounted through the raw `mountRoutes` seam logs its body, and the same canary appears in the same capture.
    The canary is under 32 characters, has no `@` or `dgt_`, and is not under a redacted key: the value scrubber (`scrub`) and Pino redaction cannot hide it,
    so its absence elsewhere is the logger's discipline and not the scrubber's. N10 proves production has no route at the probe path and reports it when mounted.
    Sabotage S3 (the request logger adds `body`) fails the absence test.
30. **P-B4** (`p-b4-malformed-body.test.ts`, rows in `m2b2-b-3b-probes-run.txt`). On `POST /api/orgs`, 16 body cases for an anonymous and a signed-in caller. The
    parser is `express.json({ limit: '100kb' })` and parses `application/json` only. Asserted: every answer is the fixed envelope byte for byte (no parser
    message, no input byte, header or log), `__proto__` and `constructor` keys give 400 `invalid_body` and leave `Object.prototype` unchanged. Recorded as
    **current behaviour, decision pending (A5/A13)**: parser failures (malformed, `null`, string, oversize, `charset=utf-16`) answer 400 or 413 for both callers before
    the guard, so a cross-site malformed or oversize body is 400 or 413, not 403; `text/plain` and form are skipped by the parser and refused 403 by the guard;
    `[]` and an empty body reach the pipeline (401 anonymous, 400 `invalid_body` signed in). Only the three rows that reach the pipeline spend a limiter attempt.
    Finding: body-parser accepts any charset starting with `utf-`, so `utf-16` fails to decode (400); a non-`utf-` charset is 415, and its own message quotes the charset (a
    canary there shows the response does not echo it). Sabotage S5 (the handler adds the parser message) fails the byte-exact envelope assertion.
31. **Strictness tripwire** (`test/support/schema-walk.ts`, unit `body-strictness.test.ts`; `RouteDef.body` exposes the declared schema). It walks every non-GET
    route's body at every level through Zod's public `z.toJSONSchema(..., { io: 'input' })` (probe P-B7 fixed what is emitted: strict objects carry
    `additionalProperties: false`, stripping ones omit it, loose ones carry `{}`), through properties, arrays, tuples, union and intersection branches, wrappers, map values and
    `$ref`s (once each). **Fail closed:** an object that strips or keeps unknown keys, a `z.record`, `z.unknown`/`z.any`, an unknown node shape or an unconvertible schema is
    reported with the route and the schema path. The only admission is an entry of `OPEN_KEY_EXCEPTIONS`, keyed `METHOD path#/schema/path`, each with a reason;
    an entry with an empty reason or one that no longer matches an open node fails. The list is empty. Negative controls: a nested non-strict fixture that `defineRoute`
    accepts, an unlisted record, a stale entry. Sabotage S4a (an optional nested `z.object` on org-create) fails the generated check; S4b (a top-level `z.object`) fails at import
    through the 2b-1 definition rule, not on an assertion. This is a test, not a definition-time rule; promoting it into `defineRoute` is an open option.

### Delivered in M2c-1 (org rename, project routes, three audit actions; evidence `docs/results/m2c1-*`)

32. **Door-bound audited repositories** (`repo/member-repos.ts`, `repo/audit-emit.ts`). `withMember` hands out `MemberRepos`: the base repositories, except that
    `orgs.update`, `projects.create` and `projects.update` write their `audit_events` row inside the method, on the same transaction, with the actor `withMember`
    verified (I4). The same method names on `withTenant` repositories (workers, M1 fixtures) do **not** audit. **Trade-off, stated plainly:** one name means two
    behaviours depending on the door, which a reader of the call site cannot see. It is contained by types (only `MemberRepos` has `orgs.update`) and by a generated test
    (`member-repos-audit.test.ts`) that lists every write method of every repository of the door and fails for one that is neither audited nor explicitly pending with a
    reason (datasets, agents and the like are pending until M3). Rejected: an explicit actor argument on the shared repositories (every M1 caller changes and a worker could
    name any actor); an audit writer called from the route handler (I4 would be a convention a new route can forget); distinct names such as `createAudited` (the unaudited
    method stays callable from the door, so the audit is optional again).
33. **Contract** (proposed spec amendments A16/A17 in `docs/results/m2c1-notes.md`). `PATCH /api/orgs/:orgId` `{ name }` answers the same `{ org, role }` as `GET`.
    Projects: list (all projects, archived included, with `archivedAt`, ordered by slug, unbounded), create `{ slug, name, gatePolicy? }` (201), read, and PATCH
    `{ name?, gatePolicy?, archived? }` with at least one key. `archived` is a boolean; the server owns the timestamp and keeps the first one while archived. `gatePolicy`
    replaces the whole object. The slug is immutable. A duplicate project slug is 409 `project_slug_taken`. A project id that is not a UUID is the same 404 as an unknown one.
    Audit details carry ids and field names only (`org.updated {fields}`, `project.created {slug}`, `project.updated {fields, archived?}`), never a value.
34. **Migration 0011** extends `audit_events_action_check` to five actions (drop and re-add). Adding a CHECK takes a lock on `audit_events` and scans it; that is fine
    while the table is small. When it is large, add the constraint `NOT VALID` and then `VALIDATE CONSTRAINT`, which scans without blocking writes.
35. **Test-only update ledger** (`dg_test_ledger` schema, harness only). A PATCH changes values, not row counts, so "exactly the declared writes" cannot see it. The
    harness installs an `AFTER UPDATE ... FOR EACH ROW` `SECURITY DEFINER` trigger on `orgs` and `projects` that records (table, row id, sorted list of changed columns);
    the app role has no privilege on the schema (`update-ledger.test.ts` proves it gets 42501 on read, insert, delete and calling the recorder). N03 compares the ledger with the
    declared `updates` of each valid request by exact equality, and a per-row md5 snapshot says that no other row changed. Sabotage S8 (a name-only PATCH that also writes
    `gate_policy`) and S7b (an extra UPDATE that changes nothing, recorded with an empty column set) fail it.
36. **`own` cases are GET-only** in the generated tenant suites. An own-org write answers 200/201 and writes, so it breaks the "nothing written" snapshot of N01 and the
    repeated variants of N17. Write routes get foreign-org, malformed-org and mixed-id cases with a valid body, and their own-org behaviour is N03 and E1.
37. **N17 body variant**: an org id (four key names) at the top level and inside every nested object of a valid body is 400 `invalid_body`, nothing written; a body naming the
    other org is not a 404 for a member of the path org. Header and query naming the other org change nothing on a valid write.
38. **Still deferred:** idempotency keys for `POST .../projects` (M3, item 12), rate limit and cap on project writes (M9), optimistic concurrency (last write wins).

### Delivered in M2c-2 (member management and the last-owner lock, DB layer; evidence `docs/results/m2c2-*`; routes are M2c-3)

39. **Last-owner invariant: one org row lock, taken first, unconditionally** (`lockOrgForMembershipChange` in `tenant/with-tenant.ts`; `members.changeRole`, `members.remove`
    and `members.leave` call it before reading anything). It is `SELECT ... FOR NO KEY UPDATE` on the `orgs` row, inside RLS (an org A transaction cannot lock org B's
    row: U7 probe, `m2c2-probe-u7-run1.txt`, 5 of 5). `NO KEY UPDATE` does not block foreign-key inserts (projects, audit events), blocks other member mutations of the same
    org, and does serialise with an org rename (documented contention, not measured as latency). **Why this and not the others.** Failure model: under READ COMMITTED two
    owners demote or remove each other, each recount sees the other's uncommitted owner row, both commit, zero owners (write skew on different rows). Rejected: (a) a
    `pg_advisory_xact_lock` on a hash of the org id: same serialisation, but outside RLS and the privilege model, global key space, hash collisions across orgs; kept as the
    fallback if the U7 probe had failed (it did not); (b) SERIALIZABLE with retry: protects only transactions that opt in, adds 40001 retries and a second door variant;
    (c) a trigger or constraint: a plain recount trigger has the same skew, and a correct one must take this same lock inside the trigger; it also breaks the owner-role
    harness that has to be able to create an ownerless org to prove A1 (item 46), and contradicts the M1 decision that the repository decides and the audit detects. A
    trigger that takes this lock remains the only DB-enforced option and is listed as a hardening step, not built. **Honest limit:** the lock protects only writers that
    take it. `createOrgWithOwner` (a new row nobody can lock) and a future invitation accept (adds only) cannot reduce owners; a writer outside the repository can, and is
    caught only by A1 after the fact.
40. **The lock is unconditional (amendment A26), and the reason is simplicity plus defence in depth, not the owner count.** The spec wording "lock when the change touches an
    owner" decides "touches an owner" from a read taken before the lock. With the compare-and-set of item 42 that stale read cannot produce zero owners (sabotage S2f
    below proves it), so the conditional rule would still be safe for the count. What it loses is the re-read of the actor under the lock (S7 in the concurrency suite: a
    demoted owner removing an admin). One code path with no pre-lock classification is easier to keep correct, and every mutation re-verifies the actor's authority.
    **Cost:** all member mutations of one org serialise (rare operations).
41. **Order inside every member mutation, after the lock:** (1) `clock_timestamp()` (freshness is judged when the lock is held, not at transaction start, which a long
    lock wait would make stale); (2) re-read the actor's membership (none: `NotFoundError`; the method's own `can()` fails on the fresh role: 403); (3) read the target
    (non-UUID or not active: the same 404 as everything else); (4) pure rules from `@driftguard/core` `member-rules.ts` (`checkRoleChange`, `checkRemoval`), first failure wins:
    R0 self (403; for remove this is an owner decision, leaving is `leave`), R2 an admin may only touch member/viewer and assign member/viewer, R3 only an owner grants or
    revokes owner, R4 fresh session for granting **or revoking** owner (item 43); (5) a role change to the current role is `changed: false` with no write and no audit
    (authorisation first); (6) CAS update; (7) owner recount; (8) audit. Input validation and the malformed-id 404 happen **before** the lock so an invalid call never
    takes it. The rule order puts forbidden before reauth, so an admin never learns that re-authenticating would help. The expectation grids in `member-rules.test.ts`
    are hand-written from the rule table and never call the module.
42. **Compare-and-set write and recount.** `UPDATE memberships SET ... WHERE id = $target AND removed_at IS NULL AND role = <observed>`: zero rows is `ConflictError`
    (409), never a silent no-op. After the write the active owners are counted in the same transaction; zero is `LastOwnerError` (409 `last_owner`) and the whole
    transaction rolls back, audit row included (fault test: a failure after the audit insert rolls back both). Audit: `member.role_changed {userId, from, to}`,
    `member.removed {userId, role}`, `member.left {userId, role}` (strict Zod, ids and role names only; `targetType 'member'`, `targetId` the membership row id).
43. **Re-authentication gate extended to revoking an owner (amendment A28; owner decision).** The spec gates only granting owner. A stolen cookie could otherwise demote or
    remove every owner. Fresh means `-60 s <= now - session.createdAt <= 15 min` (both inclusive); older, or more than 60 s in the future, or an invalid date is **stale**
    (fail closed, A36). `isFreshSession` is pure and takes the clock from the database after the lock. The 15 min window and the 60 s skew are design parameters, not measured.
    Leave is not gated. The repository cannot verify the session; it compares what the route passes (a route that passes the wrong date is sabotage S17, M2c-3).
44. **Errors and the lock timeout.** `LastOwnerError` (`last_owner`), `FreshSessionRequiredError` (HTTP code `reauth_required`; the class is not called `ReauthRequiredError`
    because the public-API pin forbids the substring "auth" in `index.ts` exports), `OrgBusyError` (SQLSTATE `55P03` mapped in `guard()`). `lock_timeout` is set with
    `set_config(..., true)` (transaction-local, only allowed in `with-tenant.ts`) before the lock, from the door option `createDatabase(url, { memberLockTimeoutMs })`: default
    3000 ms (a design parameter, not measured), integer 1..60 000, anything else (including `null`, `NaN`, `'3000'`) is a `TypeError`. Tests use 15 s for forced schedules and
    400 ms for the timeout test. No retry in the API: the client gets 503 `org_busy` (mapping is M2c-3).
45. **`GET /members` data source: migration 0013** (separate file so a privilege change is reviewed alone). `auth_users` already had RLS enabled and forced (0006) and one policy
    `auth_role_all` for the Better Auth role; 0013 does not touch the flags or that policy. It adds `GRANT SELECT (id, name, email) ON auth_users TO driftguard_app` and
    policy `auth_users_co_member` (app role, `SELECT`, visible only for users with an active membership in `app_current_org()`). `email_verified`, `image` and timestamps stay
    unreadable; writes stay 42501. Policies are per role, so Better Auth's connection is unaffected (tests: flags, exactly two policies, auth role still counts every user
    with and without `app.org_id`; whole auth and api integration suites unchanged at 20 and 121 tests). **Email projection (A27, owner decision):** owner and admin see
    emails, member and viewer do not; the member/viewer statement does not select `email` at all (proved with a statement recorder), it is not nulled afterwards.
    `EMAIL_VISIBLE_ROLES` is pinned by a literal and must equal the set of roles holding `member:role_change`. **Limit:** the column grant allows `email` for every role, so
    only the statement shape stops it; the HTTP shape and log tests are M2c-3.
46. **`db:audit` rule A1: every org with membership rows has an active owner** (detective backstop; `audit.ts`). An org whose only owner is soft-removed is reported; an org with
    no membership rows is not. `allowAuditViolations` in tests; N22 plus three non-reported shapes. The existing SP5 teardown check (audit after every integration file)
    did not trip on any existing file.
47. **Migration 0012** extends `audit_events_action_check` to eight actions, plain `DROP` + `ADD CONSTRAINT`, not `NOT VALID`: the runner executes all pending files in one transaction,
    so `NOT VALID` plus `VALIDATE` in one run holds the same lock to commit, and `NOT VALID` alone would leave an unvalidated constraint forever. The scan is fine while the
    table is small; the real fix for a large table is two transactions (runner change, out of scope). Run only on fresh test databases here, no existing database migrated.
48. **The `withMember` pin was rewritten, not weakened.** The old assertion "the callback offers no membership write" is replaced by: `TenantRepos` has no `members` key, the
    `members` door keys equal a literal list (`list`, `changeRole`, `remove`, `leave`), no `withTenant` repository method name matches `/member|role/`, and a statement
    recorder shows no `withTenant` repository statement mentions `"memberships"`. Sabotage S12 (expose `members` on the worker door) fails it.
49. **What the sabotage runs showed** (`docs/results/m2c2-predictions.md`, `m2c2-sabotage-*.txt`; one change each, byte-compared restores). The forced-schedule suite (`Gate`
    pools plus `pg_blocking_pids` plus a hand-written serial model) kills: lock removed (S1: 19 concurrency tests fail, `owners >= 1` observed 0), recount removed (S4), actor
    re-read removed (S3). Findings against my own predictions: (a) **S2 (conditional lock) keeps the owner count safe** and is killed by stale-actor tests rather than by the owner count,
    as item 40 says (S2 fails S7, S8 and the stress test, not S6: the S6 schedule parks before the stale read, so a faithful mutant S2f and a parked-later schedule S6m were needed to show it); (b) **S18 (CAS removed) survives every forced schedule** because the lock already covers them; it is killed only by a statement-text test, which is
    weak; (c) the S6 schedule _can_ reach zero owners: with the CAS and the lock for owner targets both removed it ends `owners >= 1 ... expected 0`, so each of the two
    is necessary there (the S6m mutant schedule, env-gated, parks after the pre-lock target read). (d) S16 failed for the wrong reason (ZodError), S6 (R3 on the new role
    only) is an equivalent mutant given R2. Two runs were invalid and are kept labelled (S9a syntax error, S12 Testcontainers reaper failure) and rerun.
50. **Still deferred (to M2c-3 or later):** the four routes and `mapRepoError` cases, the `member` fixture and the generated HTTP suites, S13 and S17, idempotency keys for member
    routes (deviation approved, A35: a retried `DELETE` or `leave` answers 404), the `DELETE` JSON-body caveat (the CSRF guard requires a JSON content type on every non-safe
    method), removal of `orgs.create` from the member door, session revocation for removed members (M6), pagination of the member list.

### Delivered in M2c-3 (member HTTP routes and their generated suites; evidence `docs/results/m2c3-*`)

51. **Four member routes, no rule in the handler.** `GET /members`, `PATCH /members/:userId`, `DELETE /members/:userId`, `POST /leave` (`routes/members.ts`). A handler forwards the
    path's `userId`, the body's `role` and `principal.sessionCreatedAt` unchanged and builds the answer field by field. R0-R4, the org lock, the CAS and the owner recount stay in the
    repository (M2c-2), so there is one place to get a rule wrong. Rejected: checking "may this admin touch an owner" in the route as well (a second copy of R2/R3 that can drift;
    the sabotage runs S22-S24 show the repository rules are what N04/N05 exercise).
52. **`mapRepoError` gains three cases, and two of them share a status.** `LastOwnerError` is 409 `last_owner`, `FreshSessionRequiredError` is 403 `reauth_required`, `OrgBusyError` is 503
    `org_busy` (no `Retry-After`: the API never retries). `reauth_required` and `forbidden` are both 403, so a client and every test must switch on the **code** (proposed A40); every
    N04 row asserts `status code` together. `conflict` (the CAS) is still unreachable over HTTP because the lock serialises it: mapped and unit-tested only.
53. **DELETE carries `{}`.** The CSRF guard requires a JSON content type on every non-safe method, so DELETE has a strict empty body. Tested server-side only (no body: 400
    `invalid_body`; `text/plain`: 403; array: 400; `{}`: 200). A client or proxy that drops DELETE bodies gets a 400, never a silent success.
54. **The `member` fixture kind and amendment 1: the shared fixture member is never consumed.** `fixtures.member` is the org's viewer actor (no new rows). It is used only by requests
    that cannot succeed. A request that can succeed uses state it owns: `VALID_REQUESTS[key].provision` declares the disposable target or actor, `provisionMatrix` creates it in
    N03's top-level `beforeAll` (before the "before" snapshots, so the declared deltas stay exact) and refuses a member-param write with no `provision`. Three layers enforce it: a
    guard in `perform()` (a 2xx non-GET on a path carrying a shared member id throws, naming the route and no id), `assertSharedActorsIntact` in every suite's `afterAll`, and
    negative controls. Rejected: per-test seeding (a new route could skip it) and a separate N03 pass for member routes (two oracles to keep equal). **The first red run found a defect
    in my integrity check:** the digest covered a user's memberships in ANY org, but N03 legitimately lets each shared actor `POST /api/orgs`; the digest is now scoped to the two
    fixture orgs and a control pins the reason.
55. **Session aging: disposable actors, one session row, one helper.** `setOnlySessionCreatedAtByUrl` (owner role, harness only) throws unless the user has exactly one session row.
    Every aging test uses a disposable actor from `provisionActor`, which itself throws unless sign-up plus sign-in left exactly one row (it did); the first session is aged BEFORE
    the second sign-in; `assertSessionAges` reads both `created_at` values and checks the intended ages (tolerance 30 s) before the request under test. Every stale N04 row has a
    fresh twin, and three same-request controls send one request with a stale and a fresh cookie of the same user. Not modelled: skew between the API clock (Better Auth writes
    `created_at`) and the database clock (the repository judges freshness).
56. **N05's wording does not hold over HTTP (proposed A38).** Only `leave` of the sole owner is 409 `last_owner`; self demote or remove and an admin acting on the owner stop earlier
    at R0/R2/R3 with 403 `forbidden`. N05 asserts the real order and that a refusal changes nothing (md5 of `memberships` and `audit_events`).
57. **N06 over HTTP is supplementary, and it was stronger than I predicted.** One green run (3 schedules x 20 rounds, exactly one 200 each round, loser code per a hand-written serial
    model, owners >= 1) and one run with the lock removed (S1). I predicted it would survive; it did not (two 200s in round 0 or 1 of every schedule, and the suite-end `db:audit` guard
    reported 3 A1 violations). One observation each, no repetition, not a detection rate. The forced-schedule suite of M2c-2 remains the proof.
58. **Two sabotage survivors are real blind spots of the HTTP oracle.** S16b (DELETE declared with `member:role_change`, the same role set) and S20 (the leave route declaring the wrong
    audit action; the repository writes `member.left` itself) survive all 209 integration tests and are killed only by the literal declaration table in `members-route.test.ts`.
    N03 derives its oracle from the declared action, so it cannot see a wrong declaration whose role set happens to match.
59. **Generated suites now fill paths with `fillPath`.** N17 and path-variants used `.replace(':projectId', ...)`, which would have left `:userId` literal and passed vacuously (an
    invalid body answers 400 before any lookup). Both now assert that no `:` remains in the path. The log scrubber also masks a UUID inside a logged path (a 36 character
    "long url-safe string"), so a log test selects request lines by method, suffix and status, not by exact path.

### Planned for 2c (written here so the ADR carries the whole slice; amended when built)

_Status of items 12-13 (owner decision, 2026-12-29): both were delivered in M2c-1 (items 33-37 below); the text is kept as written when planned._

12. **Owner decisions for this slice (delivered in M2c-1: items 33-34).** Audit actions `org.updated`, `project.created`, `project.updated` plus a forward-only migration (2c, with the
    code that emits them). Idempotency keys for `POST /api/orgs` and `POST /api/orgs/:orgId/projects` are **deferred to M3** (see "Deviations").
13. **Owner amendments of 2026-12-22 (to implement in 2b-2, 2b-3 and 2c; all delivered, the 2c parts in M2c-1, items 33-37):**
    - **N01 mixed-id IDOR case**, generated from the `ROUTES` fixtures: a member of org A requesting, under `/api/orgs/A/...`, a child id that
      belongs to org B must get a 404 **identical** to a nonexistent child id (status, body shape, headers apart from the request id). Delivered in
      2b-2 against the test-only probe routes (item 15); **2c must run it against the real project routes** (a route with a child fixture and a
      `VALID_BODIES` entry is picked up by the generator automatically).
    - **Generated CSRF suite** over every non-GET route in `ROUTES` (cross-origin, missing origin, `text/plain`: 403 and no write). (**delivered in
      2b-3b**, item 28: a cross-site POST is refused by layer 6 before authentication, so before the limiter.)
    - **Request body schemas use `.strict()`**: unknown fields (including `orgId`, `id`, `ownerId`) are rejected. Definition-time check delivered in
      2b-1 (item 6); it proves the **top level only**. A per-schema unknown-key test, **including nested keys**, is required for every real body
      schema when it is added. `POST /api/orgs` has a flat body (`slug`, `name`), so it has no nested keys to test: top-level unknown keys
      (`id`, `orgId`, `ownerId`, `role`, `userId`, an arbitrary key) and object-valued fields are tested in 2b-3a; the nested requirement stays for 2c
      project routes (a body with a nested object, such as `gatePolicy`) and for any other nested schema. Since 2b-3b (item 31) the generated tripwire
      walks every level of every non-GET route's body, so a 2c schema with a non-strict nested object, or an open map, fails until it is fixed or listed with a reason.
    - **Self-scoped mutating routes declare their audit action too** (`POST /api/orgs` declares `org.created`), enforced by item 6 with no exception.
      Delivered in 2b-3a.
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
  Each real body schema needs its own unknown-key test with nested keys (2b-3, 2c). **Superseded by item 31:** a generated tripwire walks every level of
  every non-GET route's body (a test; `defineRoute` itself still probes the top level only).
- **N12 is syntactic.** `const a = app; a.get(...)` and `this.app.get(...)` are not seen by lint; only N10 catches them.
- **The response-after-commit ordering** is tested with a gated fake database; no targeted sabotage was run for it.
- **P-B6 is one observation** (300 ms with closed-port URLs, no pool error); it shows pools connect lazily on this version, not that they never will.
- Timing equality of 404 responses is not asserted. (The malformed-JSON-before-authentication layer order, listed here in 2b-1, is established by P-B4, item 30.)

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
  (Since 2b-3a the map is `VALID_REQUESTS` and carries the declared status and row deltas; a wrong delta now fails N03's exact-equality check.)

Not established as of M2b-2b-3a (`docs/results/m2b2-b-3a-*`):

- **Limits across instances or restarts.** One process holds the counts; N instances allow 5 x N per hour and a restart resets them.
- **The window reset on the real stack.** The real-stack tests use the real clock and never wait an hour; the reset and the boundary are shown through
  the real `createApp` with an injected clock (`route-guards`) and in the limiter unit tests, not with a real hour.
- **Memory at the bound** is bounded by construction (`maxKeys` x 5 numbers); its size was not measured, and nothing logs a live eviction.
- **Timing equality** of a 409 and a 201 (or of a 409 and a 429) is not asserted; only status, body and headers are.
- **Wall-clock steps** are not an issue by design (monotonic clock) but were not exercised.
- **An unverified session** cannot be obtained through our configuration, so the unverified tests clear the flag with the owner role; whether Better
  Auth could ever issue one (another flow) is not established. The pipeline re-reads `emailVerified` on every request (shown: the same cookie goes
  from 201 to 403 and back to 201 as the flag changes).
- **Idempotency** is deferred to M3 (see the deviation above); a retry after a lost 201 is a 409 `slug_taken` that the caller cannot tell from a
  stranger's, and it also spends a limiter attempt.
- **E1 in full** needs project creation (2c); N08 shows POST then GET with role `owner`.
- **S8 shows the concurrent-burst assertion fails when charging moves after the handler (twice in two runs); it is a timing-dependent mechanism**, so
  the assertion could in principle pass by luck if the requests were serialised. N16 would then not catch that sabotage on that run.
- **Nested-key strictness** for `POST /api/orgs` does not apply (flat body); it is open for 2c's nested schemas. (Covered from 2b-3b by item 31.)

Not established as of M2b-2b-3b (`docs/results/m2b2-b-3b-*`):

- **Parser versus guard order for a cross-site request with a body the parser refuses.** Recorded (400 or 413, not 403), not decided: current behaviour,
  decision pending (A5/A13). The generated CSRF suite uses bodies that parse, so it does not depend on it.
- **Trusted `Origin` with `Sec-Fetch-Site: cross-site`** passes the guard; the spec is silent, so it is an observation and not a requirement.
- **Malformed bodies sent to Better Auth's own endpoints** (its parser runs after our guard): not probed. Only `POST /api/orgs` has P-B4 rows.
- **The tripwire is a test.** A schema outside `ROUTES` and the test-only probe routes is not walked, and `defineRoute` still checks the top level only.
  The walker depends on Zod 4.6.7's `toJSONSchema` input-mode output (probe P-B7); a Zod upgrade that changes it fails the walker catalogue.
- **PUT** cannot be a registry route (`HttpMethod` has none); the guard's method coverage for PUT is shown with a raw test-only route only.
- **No browser** was used: the CSRF rows are raw HTTP requests with hand-set headers. Timing and cross-instance limiter state are as in the 3a list.
- **The S2 sabotage** (guard after authentication) leaves the authenticated rows, the limiter test and the Better Auth rows green by construction; only the
  unauthenticated 403-before-401 assertions catch it.
