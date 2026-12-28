# M2c-1 notes: org rename, project routes, three audit actions

Branch `feat/m2c1-org-update-projects` from HEAD 54c1f99. Every number below comes from a run recorded in `docs/results/m2c1-*.txt`.
`docs/M2_SPEC.md`, `CLAUDE.md`, `PROJECT_PLAN.md` were not edited: proposed spec amendments are here (A16 onward) and in ADR 0017 items 32-38.

## 1. Before and after (test counts)

| Suite | Baseline (HEAD, `m2c1-baseline-*`) | After (`m2c1-verify-default.txt`) |
|---|---|---|
| core unit | 10 files / 152 tests | 10 / 155 |
| db unit | 9 / 192 | 9 / 192 |
| db integration | 34 / 604 | 39 / 640 |
| api unit | 20 / 367 | 22 / 427 |
| api integration | 19 / 113 | 20 / 121 |
| auth unit / integration, stats unit | not re-baselined | 25 / 20 / 148 (all pass; untouched code) |

Gates: `format:check` fails only on `PROJECT_PLAN.md` (known, `m2c1-verify-format.txt`); `lint`, `typecheck`, `build` pass; `db:check` prints
"history consistent, generate produces no diff" (`m2c1-verify-db-check.txt`); one default-concurrency `NO_COLOR=1 pnpm test --force`: 11 of 11 tasks successful.
`git diff --stat` of the privilege files (migrations 0002/0006/0007/0010, `privilege-matrix*.json`, the §3.2 snapshot tests) is empty (`m2c1-privilege-diffstat.txt`).

## 2. Red, then green

| Run | Result | File |
|---|---|---|
| core unit | **green on the first run** (155 pass). Deviation from "red first": core had to be real for the other packages to compile. | `m2c1-green-core.txt` |
| db integration, red | 13 failed / 62 passed, 8 files only (the new and touched suites, not the whole package; 3 assertion failures, 10 "not implemented" thrown by the audited methods under test) | `m2c1-red-db-integration.txt` |
| api unit, red | 19 failed / 408 passed (all in the two new route files, 501 handlers) | `m2c1-red-api-unit.txt` |
| api integration, red | 9 failed / 112 passed (5 files) | `m2c1-red-api-integration.txt` |
| db integration, green | 39 files / 640 | `m2c1-green-db-integration.txt` |
| api unit, green | 22 / 427 | `m2c1-green-api-unit.txt` |
| api integration, green | 20 / 121 | `m2c1-green-api-integration.txt` |

**Two red runs were red for the wrong reason and were redone.** (1) db: fixtures created their project through the audited door, which threw "not implemented" in `beforeAll`, so
whole suites failed in setup. (2) api: the same in `test/support/actors.ts` (6 suites failed in setup). Both fixtures now create the project through the unaudited
`withTenant` door (named fixture exception), which also keeps `project.created` events out of the N03 audit deltas. The logs kept are the corrected runs.
Two more first-run failures were bugs in my own tests, not red evidence: the N01 non-vacuity test still demanded an `own` case on writes, and two unit tests used an invalid
policy value (`warn`; the enum is `neutral | block`) and forgot that the parsed policy carries `schema_version: 1`.

**Already green on the skeleton, and why (so green is not mistaken for coverage):**
- core tests: core was implemented first (above).
- `repo-enum-checks` (CHECK = TS union = Zod enum): migration 0011 was real in the skeleton.
- db grants test, update-ledger test, RLS-bypass base-repo `get/getBySlug/list` tests: grants and base repositories already behaved so. Their value is the sabotage (S4, S4b).
- N17 body variants (400 at every nesting level) and the new path-variants 400 test: the strict schema parses before the 501 handler. Enforcement shown by S2, S6.
- strictness tripwire, N10, N11, CSRF generated, N12: they pick the routes up on registration; the registry and guards run before any handler.

## 3. Sabotage (one change each; backup, `cp` restore, `cmp` empty after each, `git status` shows only intended files)

Predictions were the plan's table (written before the runs). Where the assertion that fired differs from the prediction, it is stated.

| # | Change | Result (first failing assertion, raw output in the named file) |
|---|---|---|
| S1 | drop the `org.updated` emit (`member-repos.ts`) | FAILED as predicted. db: `audit-actions-produced` "expected [ 'member.added', 'org.created', …(2) ] to deeply equal [ …(3) ]"; `member-repos-audit` (4 tests incl. N24 part 2 and the generated per-method test `expected {} to deeply equal { 'org.updated': 1 }`). api: N03 `audit_events: rows added: expected 24 to be 28` (the table-level count fires before the per-action one I predicted), E1 `expected 5 to be 6`. `m2c1-sabotage-s1-{db,api}.txt` |
| S2 | org id for `withMember` taken from the body when present (`define-route.ts`) | FAILED as predicted. N17 `owner PATCH /api/orgs/:orgId + orgId at (top level): expected 404 to be 400`; unit `projects-route` "the org id handed to withMember is the PATH". `m2c1-sabotage-s2-{int,unit}.txt` |
| S3 | `'org:update': ALL` (`permissions.ts`) | FAILED as predicted. core: oracle `member x org:update: expected true to be false` plus 2 more; N03 `PATCH /api/orgs/:orgId as member of A: expected 400 to be 403`. `m2c1-sabotage-s3-{core,api}.txt` |
| S4 | `projectRepo.get` without the org filter | **Only the db test fails**, as predicted: `repo-tenant-filter-without-rls … expected { …(7) } to be null`. HTTP N01 and N15 (12 tests) stay green because RLS still hides the row. This is the reason the BYPASSRLS test exists. `m2c1-sabotage-s4-{db,api}.txt` |
| S4b | same for the `update` where clause | Same shape: 2 db tests "promise resolved … instead of rejecting"; HTTP N01/N17 (16 tests) stay green. `m2c1-sabotage-s4b-{db,api}.txt` |
| S5 | 404 code `project_not_found` for entity `project` (`errors.ts`) | FAILED. N01 mixed-id `expected 'project_not_found' to be 'not_found'` (the code assertion fires before the byte-compare I also predicted); 3 unit tests. `m2c1-sabotage-s5-{int,unit}.txt` |
| S6 | PATCH body `gatePolicy` as a non-strict `z.object` (`projects.ts`) | FAILED as predicted. Tripwire: `PATCH /api/orgs/:orgId/projects/:projectId #/properties/gatePolicy: an object that strips unknown keys (not a strict object)`; also N17 nested injection `expected 200 to be 400` and 2 unit tests. `m2c1-sabotage-s6-{unit,int}.txt` |
| S7 | handler calls `repos.orgs.update` twice | FAILED, but **not at the ledger as predicted**: each audited call also writes an event, so N03 `audit_events: rows added: expected 32 to be 28` and E1 `expected 7 to be 6` fire first. `m2c1-sabotage-s7-double-update.txt` |
| S7b | (added after S7) the repo runs the UPDATE twice but emits one event | Only the ledger sees it: `UPDATEs by table and changed columns: expected { 'orgs|': 4, 'orgs|name': 4, …(1) } to deeply equal { 'orgs|name': 4, 'projects|name': 4 }` (the second UPDATE changes no value, so it is recorded with an empty column set). E1 and state checks pass. `m2c1-sabotage-s7b-ledger-only.txt` |
| S8 | a name-only PATCH also writes `gate_policy` (granted, undeclared) | FAILED. N03 ledger: `expected { 'orgs|name': 4, …(2) } to deeply equal { 'orgs|name': 4, 'projects|name': 4 }`; E1 audit details. `m2c1-sabotage-s8-undeclared-column.txt` |

Honest reading: the update ledger earns its place only for UPDATEs that change no value or that audit differently from how they write (S7b) and for undeclared columns when the audit
row is not derived from the patch (in S8 E1 also caught it, because the audit fields are derived from the patch).

## 4. Findings in the plan, and what changed from it

F1 grants already sufficient (no amendment). F2 two migrations for M2c (0011 now, 0012 for `member.*` in 2c-2). F3 one migration for three actions. F4 N24 moved to one DB-wide test.
F5 no ADR 0018 (ADR 0017 items 32-38 instead). F6 N17 body = 400. F7 E1 uses `MemorySink`. F8 `own` GET-only. F10 `TenantRepos` unchanged.
Owner changes after the plan: no git-diff privilege test (diffstat above instead); ADR 0017 item 34 states the CHECK lock/scan; the not-established list carries lost updates and project-write limits.
Found while implementing: `CONFLICT_CODES` is global, so `projects_org_slug_unique` now answers `project_slug_taken` on any route; the org-create unit test that used that name as "another constraint"
now uses an unmapped name. A project id that is not a UUID is a 404 (handler check), not the repository's 400.
Hit while verifying: `pnpm lint` under the 2 GB cap was OOM-killed (exit 137) with Turborepo's default parallelism; it passes with `--concurrency=1` (build and typecheck run the same way).

## 5. Not established

- Lost updates: last write wins, no ETag / `If-Match`. A retried PATCH writes a second audit event; `POST .../projects` has no idempotency key (M3).
- No rate limit and no cap on project writes or project count (M9). The project list is unbounded.
- `.refine()` on the strict PATCH body works under the strictness walker (tested), but other refinements or transforms are untested.
- The ledger trigger works with the app role's grants in this harness (Testcontainers PG17); not run against any other deployment. Owner-role reads rely on the harness role having BYPASSRLS.
- Audit rows carry no request id (`request_id` is NULL, as for `org.created`).
- `archived_at` uses the API clock, not the database's.
- Stats provenance `codeSha256` moves again because core `src` changed; stats evidence was not rerun (as in ADR 0016).
- 404 timing equality is not asserted, only status, body and headers. No browser testing.
- Other write methods of the `withMember` door (datasets, agents, runs) are unaudited and listed as pending in the generated test until M3.
- The N03 oracle denies `member` and `viewer` for the new writes and allows owner and admin; there is no per-field permission (an admin can rename the org).
- The CHECK change in 0011 was applied only to fresh Testcontainers databases; no existing database was migrated.

## 6. Proposed spec amendments (not applied)

- **A16** §7: rows for `org.updated {fields:['name']}` (target org), `project.created {slug}`, `project.updated {fields, archived?}` (target project); ids and field names only.
- **A17** §4.3/§9: org and project route contract (paths, bodies, statuses; `archived` boolean with server-owned first timestamp; list = all with `archivedAt`; `gatePolicy` replaces; empty PATCH 400; `project_slug_taken`; non-UUID id is 404).
- **A18** N01: mixed-id runs on the real project routes; the 404 is also byte-equal to the 404 for an unknown sub-path under the same org; write routes have no `own` case.
- **A19** N03/A8: valid requests declare UPDATEd columns; exactness comes from the harness update ledger plus a per-row md5.
- **A20** N17: body variant is 400 `invalid_body` at every nesting level; header and query naming another org change nothing on a valid write.
- **A21** §4.1/§4.2 I4: `withMember` hands out audited repositories (door-bound); `withTenant` repositories do not audit.
- **A22** §7/§9: `member.*` actions are a second migration (0012) in 2c-2; the "M2c adds its three" wording is stale.
- **A23** N24: "produced by an integration test" is one DB-wide test; the per-file version is narrowed to the org-creation actions.
- **A24** E1: the in-memory `MemorySink` (same `EmailSink` interface), not the dev file sink.
- **A25** §4.5: project writes have no rate limit, no project cap, list unbounded (M9).

## 7. Belongs to slice 2c-2 (found, not built)

`GET /members` and the `auth_users` co-member policy; role change, remove, leave, target rules, last-owner lock, N04-N07, N22, the U7 lock probe, `db:audit` A1; migration 0012
(`member.*`); `with-member.test.ts` pins "the callback offers no membership write" and must be rewritten; `MemberRepos` still exposes `orgs.create` (should go); a `members` repository on the door;
harness `seedMemberByUrl`/`setRoleByUrl` exceptions can be partly retired; the GET-only `own` rule applies to member routes too; OQ13 and the U7 lock half remain open.
