# M2 exit criteria reconciled against the evidence (2026-12-29)

`docs/M2_SPEC.md` has no explicit exit-criteria list. By the owner's choice this table reconciles a **derived set**: the `PROJECT_PLAN.md` §7 gate, the spec goals G1-G6, every §8 test (N01-N26, E1), U1-U8, threats T1-T16 (via their proving tests), the §9 common gate and M2c commands, and the CLAUDE.md definition of done. The origin of each row is in its "From" column. Status words: **met** (I opened the named file and it shows the pass), **partly** (some of the criterion is shown, the rest is not, or only under a stated condition), **not met** (the file shows a failure or there is none and the criterion cannot be inferred). Nothing here was re-run except the two verbose integration runs and the checks listed in `m2-spec-pass2-notes.md` §5.

## Evidence keys and their limits

- **V-API** = `m2-spec-pass2-verbose-api-integration.txt`: 28 files, 209 tests passed, 0 failing lines (verbose reporter, per-test lines). Same totals as `m2c3-green2-api-integration.txt`. The counts after a test file name below are the number of its lines in V-API.
- **V-DB** = `m2-spec-pass2-verbose-db-integration.txt`: 44 files, 890 passed, 1 skipped (the skipped test is the env-gated mutant schedule S6m of `member-concurrency.test.ts`, by design). Same totals as `m2c3-gate-db-integration.txt`. Counts are lines of that test file in V-DB.
- **Unit tests** (api, core, auth, db unit) have no verbose log in this pass (the owner allowed two verbose runs only). Their evidence is the aggregate run (`m2c3-green-api-unit.txt` 495 passed in 25 files, `m2c3-gate-core-unit.txt` 334 in 11, `m2c3-gate-db-unit.txt` 208 in 10, `m2c3-gate-auth-unit.txt` 25 in 5; the DB unit total was also re-run in this pass: `m2-spec-pass2-verify-db-unit.txt`, 208) plus older verify logs that list the file by name. A unit row therefore proves "the file passed in the aggregate run", not a per-test line from this pass.
- Every run in the evidence ran on **fresh Testcontainers PostgreSQL 17 databases** with a single Node process. No existing database was migrated (migrations 0011-0013), and multi-process behaviour is argued, not tested (`m2c2-notes.md` §5, `m2c3-notes.md` §5).
- The GitHub CI results for PRs #27-#29 are not in `docs/results`. No row relies on them.

## 1. Gate and definition of done

| # | Criterion | From | Evidence | Status | Note |
|---|---|---|---|---|---|
| 1 | Cross-tenant isolation test suite passes | PROJECT_PLAN §7 M2 gate; spec header | N01 (9 lines V-API), N02 (`memberships-audit-tenant` 11, `auth-role-and-privileges` 46, `auth-users-co-member` 12 in V-DB), N17 (8 V-API), `path-variants`, `p-b3` in V-API; `m2c3-gate-db-integration.txt` | **met** | the same suites ran green in M2b and M2c-1..3 logs; see rows N01, N02, N17 |
| 2 | `pnpm install --frozen-lockfile` | spec §9 common gate | last shown in `m2b2-b-1-verify.txt` (M2b-2b-1); no M2c file mentions it | **partly** | no M2c evidence; lockfile unchanged by this docs pass but I did not check it for M2c |
| 3 | `pnpm format:check` | spec §9 common gate; CLAUDE.md | `m2c3-gate-format-check.txt`, `m2-spec-pass2-verify-format.txt`: only `PROJECT_PLAN.md` is reported, exit 1 | **partly** | `PROJECT_PLAN.md` is protected and must not be added to `.prettierignore`; every other file passes. The gate as written fails |
| 4 | `pnpm lint` | common gate; CLAUDE.md DoD | `m2c3-gate-lint.txt` 8 of 8 tasks | **met** | run with `--concurrency=1`: the default parallelism was OOM-killed (exit 137) on this 2 GB machine (`m2c1-notes.md` §4); that is an environment limit, not a lint error, but the default command was not shown to pass here |
| 5 | `pnpm typecheck` | same | `m2c3-gate-typecheck.txt` 8 of 8 | **met** | `--concurrency=1` as above |
| 6 | `pnpm build` | same | `m2c3-gate-build.txt` 5 of 5 | **met** | `--concurrency=1` |
| 7 | `pnpm test` as one command | same | one default-concurrency `pnpm test --force` on file: `m2c1-verify-default.txt` (11 of 11 tasks, M2c-1 state). M2c-2/3 ran per package: `m2c3-gate-core-unit.txt`, `-db-unit`, `-db-integration`, `-auth-*`, `m2c3-green-api-unit.txt`, `m2c3-green2-api-integration.txt`; this pass re-ran both integration suites (V-API, V-DB) and the db unit suite | **partly** | no single default-concurrency run after M2c-3; the per-package totals are the evidence |
| 8 | `pnpm --filter @driftguard/db db:check` (migration history, generate makes no diff) | spec §9 M2a-1 commands | `m2c3-gate-db-check.txt`: "history consistent, generate produces no diff" | **met** | |
| 9 | `pnpm --filter @driftguard/db db:audit` exits 0 | spec §9 "M2c adds" | `m2-spec-pass2-db-audit.txt` (saved by the owner): "db:audit: 0 violations (8 rules checked)", "exit code: 0" | **met** | the file does not name the database, the commit or the time of the run, so I cannot say which database state it covered; the CLI was never run by Claude (`m2c2-baseline-db-audit-NOT-RUN-no-env.txt`). Rule A1 is also exercised by `audit-a1-active-owner` (4 lines V-DB) and the SP5 guard after every integration file |
| 10 | New behaviour has tests; DB/Redis-touching behaviour has integration tests | CLAUDE.md DoD | the suites in sections 2-4; no Redis is used in M2 | **met** | |
| 11 | No secrets, no leftover debug code | CLAUDE.md DoD | privacy checks per slice, last `m2c3-privacy.txt` (hits inspected: test titles containing the word, one synthetic address in a sabotage log); `m2-spec-pass2-privacy.txt` for this pass | **partly** | "no leftover debug code" has no check file; only the secrets/path/connection-string grep is evidenced |
| 12 | `.env.example` updated if config changed | CLAUDE.md DoD | `m2-spec-pass2-env-example-log.txt`: last touched in M2b-2b-1; the M2c lock timeout is a door option (A37), not an env variable | **met** | |
| 13 | Every query tenant-scoped; cross-tenant access has an automated test | CLAUDE.md conventions | rows N01, N02, `repo-tenant-filter-without-rls` (BYPASSRLS test, `m2c1-sabotage-s4-db.txt`) | **met** | |
| 14 | Validate all external input with Zod at the boundary | CLAUDE.md conventions | strictness tripwire and N17 body variants (V-API), `members-route` / `projects-route` unit tests (aggregate) | **met** | |
| 15 | Retried mutating endpoints accept idempotency keys | CLAUDE.md conventions | none; deferred to M3 for orgs and projects (D1, ADR 0017 item 12) and not built for member routes (A35) | **not met** | owner-approved deviations, recorded in the spec; listed here because the criterion is a CLAUDE.md convention |
| 16 | Non-obvious decisions recorded as ADRs | CLAUDE.md conventions | ADR 0015, 0016, 0017 (items 1-59); no ADR 0018 was needed (A31) | **met** | ADR 0017 is still "proposed" (section 5) |

## 2. Goals G1-G6 (spec §1)

| # | Goal | Evidence | Status | Note |
|---|---|---|---|---|
| G1 | email+password identity with verified email | `e1-happy-path` (1 line V-API), `n14-fixation` (3), `n15-*` (9), `n23-cookies` (3); `auth` integration `m2c3-gate-auth-integration.txt` (8 files, 20 tests) | **met** | |
| G2 | a signed-up user creates an org and becomes owner | `n08-org-create` (6), `e1-happy-path` (1), `org-creation-and-audit` (10 V-DB) | **met** | |
| G3 | four roles enforced, deny by default, RLS backing | `n03-matrix-http` (5), `with-member` (29 V-DB), core permissions unit (aggregate `m2c3-gate-core-unit.txt`) | **met** | viewer read-only status is API-enforced only (spec §4.5), by design |
| G4 | authorisation re-derived from the database on every request | `n07-stale-authz` (4), `with-member` (29), N20 below | **met** | |
| G5 | minimum scaffolding for M3 and M7 | N10-N12, N20 (registry, `Principal` union); the worker rule (`withTenant(job.orgId)`) has no M2 test | **partly** | the registry and `Principal` are tested; the worker-side rule is a convention whose first consumer is M3 |
| G6 | the M2 gate: cross-tenant isolation suite | row 1 | **met** | |

## 3. Test plan §8

| ID | What | Evidence | Status | Note |
|---|---|---|---|---|
| N01 | cross-tenant HTTP suite from the registry | `n01-cross-tenant` 9 lines V-API | **met** | mixed-id on the real project routes (A18) |
| N02 | DB-level isolation, privilege snapshot | `memberships-audit-tenant` 11, `auth-role-and-privileges` 46, `auth-users-co-member` 12, `tenant-meta` 15 (V-DB) | **met** | |
| N03 | role x action matrix vs hand-written oracle; exact declared writes | `n03-matrix-http` 5 (V-API, generated: few lines, many cases); core oracle test (aggregate) | **met** | blind spot: wrong declarations with an equal role set are caught only by the literal table in `members-route.test.ts` (S16b, S20, `m2c3-sab-S16b-api-integration.txt`, `m2c3-sab-S20-api-integration.txt`) |
| N04 | escalation table | `n04-escalation` 45 lines V-API (36 table rows) | **met** | |
| N05 | sole owner | `n05-sole-owner` 5 | **met** | as amended by A38 (over HTTP only leave is 409) |
| N06 | two owners racing | proof: `member-concurrency` 23 lines V-DB (22 passed, 1 skipped by design); loops `m2c2-conc-green-run-01..31` and `m2c2-conc-red-s1-run-01..30` (green runs numbered 01-31 including one invalid run 13 that executed no tests, rerun as 31; the two red runs I checked, 01 and 30, show 19 failed / 3 passed / 1 skipped); HTTP: `n06-last-owner-race` 3 lines V-API | **met** | the HTTP version is supplementary: one green run and one lock-removed run (`m2c3-sab-S1-api-integration.txt`), not a detection rate. I checked the totals line of green runs 01, 13 (the invalid run: no tests executed), 30 and 31 and of red runs 01 and 30 only; I did not open every loop file |
| N07 | stale authorisation | `n07-stale-authz` 4 V-API; `with-member` 29 V-DB | **met** | |
| N08 | org creation cannot target an existing org (API); 201 / 409 shapes | `n08-org-create` 6 V-API; DB part `org-creation-and-audit` 10 V-DB | **met** | |
| N09 | org creation cannot add a membership to an existing org (DB), recursion probe | `first-owner-guard` 24 V-DB; sabotage `m2b1-sabotage-run.txt` (16 of 24 fail without the policy, per `m2b1-sabotage.md`; file names only, not re-read here) | **met** | |
| N10 | route-declaration meta-test on the real stack | api unit aggregate `m2c3-green-api-unit.txt` (495 passed); sabotage `m2b2-b-1-sabotage-run.txt` | **met** | unit test, no per-test line from this pass |
| N11 | unauthenticated probe of every enumerated route | `n11-unauthenticated` 5 V-API | **met** | |
| N12 | lint probes bite | `m2b2-b-1-probes.md` P-B2 table (before: 0 messages, after: N12 errors, probe file deleted); `n12-lint.test.ts` in the api unit aggregate; `apps/api/eslint.config.mjs` last changed in M2b-2b-1 (`m2-spec-pass2-env-example-log.txt`) | **met** | the "create a probe, lint must fail, delete" command was run in M2b-2b-1 only, not repeated in M2c; the unit test resolves the real merged config on every run |
| N13 | CSRF matrix, generated | `n13-csrf` 12 + `csrf-generated` 7 V-API; unit `csrf-generated` (aggregate) | **met** | no browser was used |
| N14 | fixation | `n14-fixation` 3 V-API | **met** | |
| N15 | enumeration, org probing | `n15-enumeration` + `n15-org-probing` 9 V-API | **met** | timing is not asserted |
| N16 | limiters (sign-in, org creation) | `n16-limiter` + `n16-org-limiter` 9 V-API | **met** | per-process state; N instances allow 5 x N per hour |
| N17 | org id from the path only | `n17-path-only-org` 8 V-API | **met** | |
| N18 | Better Auth endpoints off the allowlist return 404 | `m2a3-verify.txt` line 197 (N18 through the real app) and `packages/auth/test/unit/endpoint-inventory.test.ts`; both in the unit aggregates | **met** | unit |
| N19 | no secrets in logs; create-org canary | `n19-logs` + `n19-org-create-logs` 12 V-API | **met** | |
| N20 | `Principal` has no role or org | `m2a3-verify.txt` line 84 (`principal.test.ts`, 3 tests); core aggregate `m2c3-gate-core-unit.txt` | **met** | unit |
| N21 | production start refuses dev sink and localhost origins | `m2a3-verify.txt` line 211 (`production-safe.test.ts`, 13 tests); api unit aggregate | **met** | unit |
| N22 | A1 detects tampering, orgs without memberships not reported | `audit-a1-active-owner` 4 V-DB; `m2c2-red-db-a1.txt` then `m2c2-green-db-a1.txt`; `m2-spec-pass2-db-audit.txt` (0 violations on the owner's run) | **met** | |
| N23 | cookie attributes | `n23-cookies` 3 V-API | **met** | |
| N24 | every audit action produced by a test; fault rolls back both; CHECK = TS union | `audit-actions-produced` 1, `member-repos-audit` 19, `org-creation-and-audit` 10 (V-DB); `repo-enum-checks` in V-DB (not counted) | **met** | the produced-by-a-test check is one DB-wide test (A23) |
| N25 | M1 suites with `GLOBAL_TABLES`, `app.user_id` cleared | `pooled-connection-leak` 12, `tenant-meta` 15 V-DB; whole V-DB run 44 files | **met** | |
| N26 | spoofed client-IP header | `n26-client-ip` 5 V-API | **met** | |
| E1 | happy path end to end | `e1-happy-path` 1 line V-API (one long test) | **met** | it is the only gate for migration 0013 through the real sign-up flow (A24, A30) |

## 4. Probes U1-U8 (spec §0)

| # | Evidence | Status | Note |
|---|---|---|---|
| U1 | `m2a2-probes.md` (U1: three of four tables written by sign-up; `auth_verifications` not written) | **met** | spec wording for the fourth table was already corrected |
| U2 | `m2a3-probes.md` U2 section | **met** | |
| U3 | `m2a3-probes.md` U3 section | **met** | |
| U4 | `m2a2-probes.md` U4 (32 endpoints), `endpoint-inventory.test.ts` | **met** | |
| U5 | `m2a3-probes.md` U5 section | **met** | |
| U6 | `m2b2-b-1-probes.md` U6 (Express 5.3.0 stack shape), `apps/api/package.json` pins 5.3.0 | **met** | |
| U7 | `now()` half: `m2b1-probes.md`; lock half: `m2c2-probe-u7-run1.txt` (5 of 5), `u7-org-lock-probe` 5 lines V-DB | **met** | |
| U8 | `m2a2-probes.md` U8 section; no `42501` in M2a-3 flows (ADR 0015) | **met** | re-run U8 when password reset lands (M6) |

For U1-U8 I opened the section headings of the named probe files in this pass, not every measurement.

## 5. Threats T1-T16 (spec §2)

A threat is "met" when its proving tests (named in the spec's threat table) are met above.

| T | Proving tests | Status | Residual (documented, not a failure) |
|---|---|---|---|
| T1 | N01, N02, N17 | **met** | |
| T2 | N03, N04 | **met** | |
| T3 | N05, N06, N22 | **met** | the DB does not enforce it; A1 is detective, a writer outside the repository can orphan an org (A34) |
| T4 | N07, N20 | **met** | a request in flight at removal may finish (spec §4.2) |
| T5 | N08, N09 | **met** | |
| T6 | N23, N02, N18 | **met** | no revoke-other-sessions until M6; removed members' other sessions stay valid (A25) |
| T7 | N14 | **met** | |
| T8 | N13 | **met** | a trusted `Origin` with `Sec-Fetch-Site: cross-site` passes (D2) |
| T9 | N19 | **met** | |
| T10 | N15 | **met** | the slug conflict is an accepted existence oracle |
| T11 | N16 | **met** | no per-account throttle until M7 |
| T12 | N02, N12, N17 | **met** | |
| T13 | N10, N11, N12 | **met** | |
| T14 | N18 | **met** | |
| T15 | N21 | **met** | |
| T16 | N16 | **met** | per-process state |

## 6. Totals and what is unmet

Counted from the rows above:

| Section | Rows | Met | Partly | Not met |
|---|---|---|---|---|
| 1 Gate and definition of done | 16 | 11 (rows 1, 4, 5, 6, 8, 9, 10, 12, 13, 14, 16) | 4 (rows 2, 3, 7, 11) | 1 (row 15) |
| 2 Goals G1-G6 | 6 | 5 | 1 (G5) | 0 |
| 3 Tests N01-N26 and E1 | 27 | 27 | 0 | 0 |
| 4 Probes U1-U8 | 8 | 8 | 0 | 0 |
| 5 Threats T1-T16 | 16 | 16 | 0 | 0 |
| **Total** | **73** | **67** | **5** | **1** |

The 73 are rows, not independent criteria: G6 restates row 1, and each threat row restates its proving tests.

Unmet or only partly met:
1. **Idempotency keys** (row 15, not met): deferred by owner decision; `PROJECT_PLAN.md` §7 lists idempotency keys under M7 while the spec and ADR 0017 say M3 (open conflict, in `m2-handoffs.md`).
2. **`pnpm format:check`** (row 3): fails only on the protected `PROJECT_PLAN.md`.
3. **`pnpm install --frozen-lockfile`** (row 2): no M2c evidence file.
4. **`pnpm test` as one command** (row 7): no single default-concurrency run after M2c-3.
5. **No leftover debug code** (row 11): no check file.
6. **G5 worker-side rule**: convention, no M2 test.
7. Environment limits that do not change a status but qualify it: lint, typecheck and build ran with `--concurrency=1`; evidence is from fresh Testcontainers databases only; the `db:audit` file does not say which database it ran against.

## 7. ADR 0017 (status "proposed")

The criteria that depend on ADR 0017 (door, matrix, registry): T1, T2, T4, T12, T13, T16, I1-I5, D-M2-9, N01, N03, N04, N05, N06, N07, N08, N10, N11, N12, N15, N16, N17 and the member and project route rows. **All are "met" above.** The unmet or partly met rows (2, 3, 7, 11, 15, G5) do not depend on the ADR's decisions, except idempotency (row 15), which ADR 0017 itself records as a deviation and which acceptance would not change. The acceptance question is put to the owner separately.
