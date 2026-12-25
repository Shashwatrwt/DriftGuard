# M2b-2b-3a notes: `POST /api/orgs` and the per-user limiter

Branch `feat/m2b2b3a-org-create`, uncommitted. Decisions: ADR 0016 items 7-10 and ADR 0017 items 20-27. Raw outputs: the other `m2b2-b-3a-*.txt`
files. Every number below is copied from one of them (the derived ones are labelled).

## 1. Measurements (before / after)

| Measure                           | Before (HEAD, `-baseline-unit.txt`)                    | After                                                                    |
| --------------------------------- | ------------------------------------------------------ | ------------------------------------------------------------------------ |
| api unit                          | 15 files, 244 tests                                    | 18 files, 324 tests (`-green-unit.txt`, `-verify-default.txt`)           |
| api integration                   | not run at HEAD; **79 derived** (91 minus 12 new tests) | 16 files, 91 tests (`-green-integration.txt`, `-verify-api-integration.txt`) |
| db integration                    | not run before                                         | 34 files, 604 tests (`-verify-db-integration.txt`)                       |
| full `pnpm test --force` (default concurrency, `NO_COLOR=1`) | not run before                | 11 of 11 tasks successful (`-verify-default.txt`)                        |
| lint, typecheck, build            |                                                        | 8/8, 8/8, 5/5 tasks successful                                           |
| format:check                      |                                                        | only `PROJECT_PLAN.md` fails (known, protected file)                     |

New unit tests: 80 (324 - 244). New integration tests: 12 (n08 six, n16-org five, N03 "exactly the declared writes" one).

## 2. Red and green

Red = a skeleton that compiles: the limiter always allows and records nothing, the pipeline does not check the verified flag, `POST /api/orgs`
answers 501, no `CONFLICT_CODES`.

- Unit (`-red-unit.txt`): 42 failed, 282 passed. All 42 are assertion failures (`expected 501 to be 201`, `expected true to be false`, stats
  `{size 0...}` against the expected counters).
- Integration (`-red-integration.txt`): 13 failed, 78 passed: the 12 new tests plus the changed N03 "oracle-allowed" test (`expected 501 to be
  201`). One n08 test first failed with a `TypeError` (it read `.org.id` from a 501 body); I added an assertion on the status before the read and
  reran the file (`-red-integration-n08-rerun.txt`): 6 failed, all assertions.
- **38 of the 80 new unit tests were already green on the skeleton.** They test code the skeleton already contained, not enforcement: the
  definition-time rules for `rateLimit` / `requireVerifiedEmail` (written before the red run), the framework's strict body parse (the `id`,
  `orgId`, `ownerId` unit tests), the declaration checks over `ROUTES`, and the test-support helpers (`perform` 429 guard, budget counter,
  `validRequestFor`). Their sabotage coverage is S9 (declaration checks) and the rest of the table below. They are not evidence that the
  enforcement works; the 42 red-then-green tests and the nine sabotages are.
- Green: unit 18 files / 324 tests, integration 16 files / 91 tests, both on the first green run after implementation. N01, N10, N11, N15, N17
  needed **no change** and picked the new route up on their own; no generated suite failed for any reason other than the declared fixture changes
  (F1 `VALID_REQUESTS`, F2 N03 declared writes, F3 path-variants write self route).
- The declared numbers (`orgs +1, memberships +1, audit_events +2; org.created +1, member.added +1`) were written into `VALID_REQUESTS` with the
  skeleton, from spec N08, §3.4 and §7 (comment beside the entry), before any run; the red run shows them present while the route answered 501.

## 3. Sabotage (one change each; file copied to the scratchpad first, restored with `cp`, `cmp` printed nothing and exited 0 each time)

| #   | Change                                                                                               | File                                          | Failed on an assertion (first failing line of the run)                                                                                                                       | Evidence                                |
| --- | ---------------------------------------------------------------------------------------------------- | --------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------- |
| S1  | delete the limiter check block                                                                       | `apps/api/src/http/define-route.ts`           | n16-org: 5 tests, e.g. `expected 201 to be 429`; route-guards: 8 tests, e.g. `expected 201 to be 429`                                                                        | `-sabotage-s1-integration.txt`, `-unit` |
| S2  | key the limiter by `req.ip` instead of the user id                                                   | same                                          | n16-org `the key is the USER`: `other address: expected 201 to be 429`; route-guards: `same user, another address: expected 201 to be 429`                                    | `-sabotage-s2-*`                        |
| S3  | the 409 body also carries `constraint`                                                               | same                                          | n08: `expected '{"error":{"code":"slug_taken","reques…' to be '…'` (byte-exact body); org-create-route: 4 tests, same form                                                    | `-sabotage-s3-*`                        |
| S4  | delete the `requireVerifiedEmail` check                                                              | same                                          | n08 `an unverified account`: `expected 201 to be 403`; route-guards: 3 tests, `expected 201 to be 403`, `expected 400 to be 403`                                              | `-sabotage-s4-*`                        |
| S5  | delete the `org.created` audit insert (db dist rebuilt, rebuilt again after restore)                 | `packages/db/src/org/create-org-with-owner.ts`| N03 `exactly the declared writes`: `audit_events: rows added: expected 8 to be 16`; n08: `expected 1 to be 2`                                                                 | `-sabotage-s5-integration.txt`          |
| S6  | an extra insert into the undeclared `projects` table, inside the creating transaction (db dist rebuilt) | same                                       | N03 `exactly the declared writes`: `projects: rows/md5 changed with no declared delta: expected { rows: 12, …(1) } to deeply equal { rows: 4, …(1) }`                        | `-sabotage-s6-integration.txt`          |
| S7  | the handler calls `createOrgWithOwner` twice (a declared table over-written)                         | `apps/api/src/routes/org-create.ts`           | N03 `orgs: rows added: expected 16 to be 8` (a `>=` check would pass); n08 `expected 2 to be 1`                                                                              | `-sabotage-s7-integration.txt`          |
| S8  | **strong form:** `check()` stays before the handler, `record()` moves after it (in a `finally`)      | `apps/api/src/http/define-route.ts`           | n16-org `a burst of 8 concurrent requests gives exactly 5 x 201 and 3 x 429`: `expected [ 201, 201, 201, 201, 201, 201, …(2) ] to deeply equal [ 201, 201, 201, 201, 201, 429, …(2) ]`. The 12 route-guards tests (sequential) **pass**, as expected. Same failure in a second run. | `-sabotage-s8-integration.txt`, `-integration-rerun.txt`, `-s8-unit.txt` |
| S9  | remove `rateLimit` from `org-create`'s declaration                                                   | `apps/api/src/routes/org-create.ts`           | define-route generated check: `expected [ 'POST /api/orgs' ] to deeply equal []`; also org-create-route declaration, `expected undefined to deeply equal { max: 5, windowMs: 3600000 }`, route-cases budget (`no rate-limited route in the matrix`), and 5 n16-org tests | `-sabotage-s9-*`                        |

Notes: S5's N03 run stops at the first failing assertion (the table row count); the per-action audit check was not reached in that run (n08 also
failed). S6: the extra insert was **accepted** by the app role (the other four N03 tests passed), so the failure is the quoted delta assertion and
not a status. S8 is the strong form asked for (the check is still before the handler, only the recording moved); the weaker form (the whole
`attempt()` after the handler) was not needed.

## 4. Observed, not assumed

- `Retry-After` on the real stack is asserted to be a whole number in [3500, 3600]; the exact value was not recorded. Through the injected clock it
  is `3600` at the instant of exhaustion and `1` one millisecond before the oldest attempt leaves (route-guards, limiter unit tests).
- A 409 from a stranger and from the slug's own owner are byte-equal apart from the request id (n08, `sameResponse`).
- The same session cookie moves 201 -> 403 -> 201 as `email_verified` is cleared and restored (n08); `GET /api/me` still answers 200 with
  `emailVerified: false` while it is cleared.

## 5. Spec amendments, proposed only (`docs/M2_SPEC.md` is not edited)

A1-A7 and A8 follow the numbering of the earlier slices. Where each one lives today:

| #   | Subject                                                                                                   | Where it exists today                                                                                    |
| --- | --------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| A1  | §4.3, §4.1: add `me:read` (self scope, no roles)                                                          | `m2b2-b-1-probes.md`                                                                                     |
| A2  | §4.1, N12, T12: `no-restricted-imports` is not the mechanism; lint selectors + narrowed `ApiDatabase`    | `m2b2-b-1-probes.md`                                                                                     |
| A3  | audit actions `org.updated`, `project.created`, `project.updated` with a forward-only migration (2c)       | named in the M2b-2a hand-off (memory note) and ADR 0017 item 12; **no results file states its wording**  |
| A4  | I5 and the sliding session (resolved in code by `fix/session-read-only`; the spec wording is still unwritten) | `m2b2-b-2-probes.md`, ADR 0017 items 17 and 19, `session-read-only-notes.txt`                            |
| A5  | idempotency deferral and malformed-JSON ordering                                                          | named in `m2b2-b-1-probes.md` ("waits for P-B4"); P-B4 is slice 3b                                       |
| A6  | §9 slice split. **Extend with:** 2a, 2b-1, 2b-2, 2b-3a (org creation + limiter), 2b-3b (CSRF suite, N19 create-org, P-B4, nested keys), 2c | `m2b2-b-1-probes.md`; extended here                                                          |
| A7  | N10 allowlist wording: an ordered list of tagged infra layers plus the one auth mount; nested router is a failure; no `public` scope | `m2b2-b-1-probes.md`                                                         |
| A8  | N01 / N03 / N17 / path-variants wording (**written out here; until now it existed only in chat**), below  | this file                                                                                                |
| A9  | §5.3 `POST /api/orgs` row                                                                                 | new, below                                                                                               |
| A10 | §4.1, §4.3: unverified `org:create`                                                                       | new, below                                                                                               |
| A11 | N08 wording                                                                                               | new, below                                                                                               |
| A12 | N16 org part                                                                                              | new, below                                                                                               |

**A8 (§8 N01, N03, N17 and the path-variants suite).** The "no writes" snapshot shared by N01, N03, N17 and the path-variants suite covers every
tenant table plus `auth_users`, `auth_accounts`, `auth_verifications` and `auth_sessions`. It is valid for **live** sessions only: a request that
presents an expired cookie deletes that dead row (A4), so a suite that sends one must not use this snapshot. N03 additionally asserts **exactly the
declared writes**: for every route whose valid request writes, the test declares by hand, from this spec, the success status, the rows added per
table and the audit events added per action. After the valid calls, every table without a declared delta is byte-identical (rows and md5), every
declared table has grown by exactly (declared rows x successful calls), and the per-action audit counts agree, all compared with exact equality
(`===`, never `>=`). An allowed role's valid request expects the route's declared status, not a fixed 200. A 429 inside a generated suite is a
failure, and the number of requests each user sends to a rate-limited route stays at least one below its limit.

**A9 (§5.3, row `POST /api/orgs`).** "5 per rolling hour per user. A sliding log (at most five timestamps per user), keyed by the authenticated
user id (never the address or the session). Every authenticated, verified attempt that reaches the handler counts, including those that end in 400 or
409, because the slug conflict is an accepted existence oracle (T10); a refused (429) attempt is not recorded. Checking and recording are one
synchronous step before the body is parsed. Memory is bounded (10 000 keys; expired keys are dropped first, then the least recently recorded live
key, counted). The limiter lives in the route pipeline after authentication, not as an Express layer before it (the key needs the principal). A 429
carries `Retry-After` (whole seconds, RFC 9110), not Better Auth's `X-Retry-After`. State is per process: N instances allow 5 x N per hour (M7:
Redis)."

**A10 (§4.1, §4.3).** "`org:create` is a self-scoped action whose route declares `requireVerifiedEmail`: an authenticated caller whose email is not
verified gets 403 `email_unverified`, decided from the database on every request, before the rate limit is charged and before the body is parsed.
The flag is a route declaration, not a permission-matrix row."

**A11 (N08).** "A successful create answers 201 with `{ org: { id, slug, name }, role: 'owner' }` and writes exactly one org, one owner membership
and two audit events. A slug conflict answers 409 with exactly `{"error":{"code":"slug_taken","requestId":...}}`: no org id, owner, slug, name or
constraint name, byte-equal for a stranger and for the slug's owner."

**A12 (N16, org part).** "The sixth creation attempt by a user inside one hour is 429 with `Retry-After` (whole seconds inside the window).
The key is the user: another address, another session of the same user, or the same user's failed attempts (400, 409) all count; another user from the
same address is unaffected. Eight concurrent attempts by one user give exactly five 201 and three 429."

## 6. Not established

Limits across instances or restarts; the real-stack window reset (shown only with an injected clock and in unit tests); memory at the bound
(bounded by construction, size not measured, no eviction logging); timing equality of 409 against 201 or 429; behaviour under a wall-clock step
(monotonic clock by design, not exercised); whether Better Auth could ever issue an unverified session (the test clears the flag with the owner
role); idempotency (deferred to M3, ADR 0017); E1 in full (needs 2c); the S8 failure depends on request timing (it failed in both runs; the printed
array starts with six 201s each time, but a serialised run could pass); the exact real-stack `Retry-After` value; nested-key strictness (the body is
flat; open for 2c). Nothing was committed or pushed.

## 7. Belongs to slice 3b (found, not built)

- Generated CSRF suite over every non-GET route (now non-vacuous: `POST /api/orgs`). Derived from the code, not tested here: a cross-site POST is
  refused 403 by layer 6 before authentication, so it is never charged.
- N19 body-logging control for create-org (a slug or name in no log line; the limiter and the 409 path log nothing of their own).
- P-B4 malformed-JSON ordering (400 `bad_request` from layer 5 before authentication, so also never charged; a top-level `null` body is such a 400,
  not `invalid_body`).
- Nested-key strictness for 2c schemas; optionally a log line when a live key is evicted.
