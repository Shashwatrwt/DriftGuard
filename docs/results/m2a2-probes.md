# M2a-2 probes (2026-12-20)

Raw output: `docs/results/m2a2-probes-run.txt`, written by the probe tests themselves (`PROBE_LOG`), not typed by hand. Every "Observed" line below quotes a line of that file. Versions: `better-auth` and `auth` 1.7.31, `drizzle-orm` 0.45.4, Postgres 17 (Testcontainers), Node 26.15.0. Commands:

```
PROBE_LOG=$PWD/docs/results/m2a2-probes-run.txt pnpm --filter @driftguard/auth test:unit
PROBE_LOG=$PWD/docs/results/m2a2-probes-run.txt pnpm --filter @driftguard/auth test:integration
```

Scope of this slice: probes that need no HTTP layer (U1, U4, U8, adapter lookup, email case, sign-up atomicity). Probes U2, U3, U5 are M2a-3.

All probes drive Better Auth through `auth.api.*` on a pool connected as `driftguard_auth` against a migrated database (migrations 0000-0007). `auth.api` calls skip Better Auth's HTTP-level checks (limiter, origin check); that is why the HTTP probes are separate.

## U1: UUIDv7 ids end to end: confirmed for three tables; the spec wording is wrong for the fourth

- **Observed.** After sign-up, verification and sign-in, as read back by the owner role:
  `auth_users.id 01a29385-865f-75bf-…`, `auth_accounts.id 01a29385-8662-7132-…` with `user_id` equal to the user id, `auth_sessions.id 01a29385-869d-726e-…` with `user_id` equal to the user id. All three match the UUIDv7 pattern (version nibble 7, variant 8-b); the shared `01a29385-` prefix is the millisecond timestamp, which is what v7 ids look like when generated in the same second.
- **`auth_verifications`:** the sign-up, send-verification-email, verify-email and sign-in flows wrote **no row** (`U1.verifications-untouched-by-email-flows`: count 1 before, 1 after; the one row is from the previous test). Verification links are signed JWTs, so there is nothing to store. The id generation for that table is proven through the adapter's own create-verification path, the only way Better Auth writes it: `createVerificationValue` returned and stored `01a29385-86ab-7741-83e2-e01b3b10a4ae`, UUIDv7.
- **Spec wording problem.** §0 U1 ("M2a: sign-up writes all four tables"), the U1 row of §9 and the M2a-2 brief assume sign-up writes `auth_verifications`. It does not. The table is not used by any of the six exposed endpoints; it becomes live only with password reset or similar flows (M6). §3.2 gives `driftguard_auth` four privileges on it; those are currently unused.
- **Falsifies:** §0 U1 wording (not ADR 0015 decision 1, which holds for all four tables).

## U4: endpoint inventory: 32 endpoints on the configured instance

- **Observed** (`U4` line): total 32 (method, path) pairs. The six we expose are all present with the expected methods: `POST /sign-up/email`, `POST /sign-in/email`, `POST /sign-out`, `GET /get-session`, `GET /verify-email`, `POST /send-verification-email`. The other 26: `GET /account-info`, `GET|POST /callback/:id`, `POST /change-email`, `POST /change-password`, `GET /delete-user/callback`, `POST /delete-user`, `GET /error`, `POST /get-access-token`, **`POST /get-session`**, `POST /link-social`, `GET /list-accounts`, `GET /list-sessions`, `GET /ok`, `POST /refresh-token`, `POST /request-password-reset`, `GET /reset-password/:token`, `POST /reset-password`, `POST /revoke-other-sessions`, `POST /revoke-session`, `POST /revoke-sessions`, `POST /sign-in/social`, `POST /unlink-account`, `POST /update-session`, `POST /update-user`, `POST /verify-password`.
- **Notes for M2a-3 (N18).** `get-session` exists as both `GET` and `POST`; the spec's allowlist names `get-session` without a method, so the allowlist must be (method, path), and `POST /get-session` must be refused. Three inventory entries carry path parameters (`/callback/:id`, `/reset-password/:token`), which the N18 test must instantiate with a concrete value.
- **Not covered by this inventory:** Better Auth's router may answer paths that are not in `auth.api` (it answers `GET /ok` and `GET /error`, which are here, but nothing says there are no others). M2a-3's N18 tests path variants through the real handler, not only this list.
- **Falsifies:** nothing in §5.1 (six endpoints exist); confirms T14's premise that many more exist.

## U8: columns written by the six exposed endpoints

Method: a Drizzle logger on the auth pool captured every SQL statement while all six endpoints ran their success and failure paths, including the sliding session refresh and the clean-up of an expired session; the SQL was parsed per table.

- **Observed** (`U8` line):

  | Table                                                     | INSERT column list                      | UPDATE columns                | DELETE | Note                           |
  | --------------------------------------------------------- | --------------------------------------- | ----------------------------- | ------ | ------------------------------ |
  | `auth_users`                                              | all 7 columns                           | `email_verified`, `updated_at` | none   |                                |
  | `auth_accounts`                                           | all 13 columns                          | **none**                      | none   |                                |
  | `auth_sessions`                                           | all 8 columns                           | `expires_at`, `updated_at`    | yes    | 2 deletes: sign-out, expiry    |
  | `auth_verifications` (adapter path only, not the six endpoints) | all 6 columns                     | none                          | yes    | `U8.verifications-adapter-path` |

- **First attempt, recorded because it was wrong.** The first run backdated only `auth_sessions.updated_at` to force the sliding refresh; no UPDATE on `auth_sessions` was issued and the probe's own non-vacuity assertion failed. The refresh is decided from `expires_at`; the probe now moves both columns the way two days of real time would (`expires_at = now() + 5 days`, `updated_at = now() - 2 days`), and then `auth_sessions` shows `expires_at, updated_at`.
- **Consequences, applied in migration 0007:**
  1. UPDATE on `auth_users` is narrowed to `(email_verified, updated_at)` and on `auth_sessions` to `(expires_at, updated_at)`. SELECT, INSERT, DELETE unchanged. Verified by the db integration suite: the privilege snapshot equals the effective column privileges exactly (via `has_column_privilege` for every column), UPDATE of `email`, `name`, `id` (users) and `token`, `user_id`, `user_agent` (sessions) is refused with `42501`, and `SELECT ... FOR UPDATE` still works. The auth integration probes (which are the flows themselves) pass against the narrowed grants.
  2. **INSERT is not narrowed:** each INSERT lists every column of its table, so a column-level INSERT grant would equal the table-level one.
  3. **Left unchanged, owner decision needed** (spec §3.2 rows, per the answer to Q1): `UPDATE` on `auth_accounts` has zero observed use, and `auth_verifications` is untouched by the six endpoints. Both keep their §3.2 table-level grants, marked `unchanged` in `privilege-matrix-m2.json`.
- **Not exercised:** branches that need a token our server never mints (for example `verify-email` with an `updateTo` claim, which only the disabled change-email flow creates). If a later slice enables such a flow, re-run this probe.
- **Falsifies:** §3.2's wording that the auth role needs UPDATE on all four tables (it does not, on the six endpoints).

## Adapter table lookup by `modelName`: works

- **Observed** (`adapter-lookup` line): statements issued by the Drizzle adapter reference all four tables (`auth_accounts`, `auth_sessions`, `auth_users`, `auth_verifications`), and no warn/error line was logged by Better Auth during the flows (`warnOrErrorLogs: []`). So the adapter found each table by its `modelName` through the `@driftguard/db/auth-schema` export identifiers. This does not show that the adapter's own `validateSchema` check ran; it shows that nothing it would report was reported.
- **Closes:** the ADR 0015 "not established" item on table lookup.

## Email case-sensitivity

- **Observed** (`email-case.*` lines): signing up `Mixed.Case-…@Example.Test` and then `mixed.case-…@example.test` left exactly one row, stored lower-case. After verification, sign-in with the mixed-case, the lower-case and the upper-case spelling all returned 200.
- **Database level** (`email-case.db-constraint`): an owner-role insert of `MIXED.case-…@example.test` while the lower-case row exists was **accepted** (`outcome: inserted`). `auth_users_email_unique` is a plain unique constraint on a text column and is case-sensitive.
- **Consequence.** Uniqueness by address rests on Better Auth lower-casing every address before it reaches the database; the database does not back it up. Not a spec contradiction (the spec does not claim otherwise), but ADR 0015's open question is now answered: **case-sensitive**. Hardening (a unique index on `lower(email)`) would make the committed schema differ from `auth generate` output beyond the reviewed list, so I did not add it; it is a decision for you (it would also need a drift-test deviation).

## Sign-up atomicity (adapter option `transaction: true`)

- **Observed** (`signup-atomicity.*`): with a trigger that makes the `auth_accounts` insert fail, sign-up failed (`signUpFailed: true`), left 0 user rows and 0 account rows, and the same address then signed up successfully (1 user, 1 account).
- **Control** (last lines of the run file): the same probe with the option set to `false` left **1 orphan user row** and 0 accounts, and the no-orphan assertion failed. So the option is what prevents the orphan, and the probe can fail. The option was restored to `true`.

## Schema drift test (not a probe, recorded for completeness)

`auth generate` run from the shipping options equals the committed schema except uuid ids and `timestamptz` (the generator still emits `text` ids and zone-less timestamps, asserted so the deviation list cannot go stale), and exactly the two reviewed foreign keys cascade. A deliberate extra `additionalFields` entry in the options made the test fail with `auth_users.sabotage: only in the generated schema`; it was reverted.

## Spec findings that need your decision

1. **§0 U1 / §9 / brief wording:** sign-up does not write `auth_verifications` (see U1).
2. **§3.2 grants with zero observed use:** `UPDATE` on `auth_accounts`; all four privileges on `auth_verifications`. Left unchanged.
3. **Email uniqueness is not enforced case-insensitively by the database** (see email case).
4. **`POST /get-session` exists** next to `GET /get-session`; §5.1's "six endpoints" list needs methods.

## Hand-off to M2a-3 (the Express skeleton and every HTTP-level test and probe)

Not started in this session. What M2a-3 must do, including your changes to the approved plan:

- **CSRF guard on `/api/auth/*` too.** Our guard applies to non-safe methods on `/api/auth/*` as well as our own routes. **§5.2 wording change for you to make:** the layer-1 row ("`/api/auth/*` — Better Auth origin + Fetch Metadata checks; we keep them on") gains "and our own guard (layer 2)"; the layer-2 row's "Applies to" changes from "every non-safe route of ours" to "every non-safe route, including `/api/auth/*`"; the T8 mitigation text and N13 gain the login-CSRF case (a cross-site `POST /api/auth/sign-in/email` **without** a cookie must be 403; Better Auth's own check only runs when a `Cookie` header is present, per source, to be probed). Open point for the test: the guard requires `Content-Type: application/json`; confirm Better Auth's client sends it on `sign-out` and `send-verification-email` (an empty-body POST may not).
- **Spoofed client-IP test (new).** A client-sent `x-driftguard-client-ip` and a client-sent `X-Forwarded-For` must not move the caller into another limiter bucket; two clients must not share a bucket; with `TRUST_PROXY_HOPS` set, the address comes from the proxy hop. The package already exposes `CLIENT_IP_HEADER`; the app must delete any inbound value and set it from `req.ip`. (Source: Better Auth's default `x-forwarded-for` handling returns no IP when the header has more than one entry, which in production would put every user in one shared bucket.)
- **N19 is a must-land**, including the Better Auth logger scrubbing (`scrubLogText`, level `warn`) and a sentinel e-mail in addition to the spec's four sentinels.
- **U3 is the first thing to cut** (login-event hooks versus the Express wrapper).
- Remaining: Express 5 app factory, allowlist by (method, path), `.env.example` additions (`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL`, `TRUSTED_ORIGINS`, `EMAIL_SINK=dev`, `API_PORT`, `TRUST_PROXY_HOPS`; none are read by `packages/auth`, which takes explicit config), the sinks, Pino with redaction, production refusals, N13/N14/N15/N16/N18/N21/N23, probes U2/U5, `.dev-mail/` in `.gitignore`, `pnpm-lock.yaml` additions for `express`, `@types/express`, `pino`.
- **Spec rows to renumber** (not edited; your call): §9 table: the M2a-2 row splits into M2a-2 (package, drift test, U1/U4/U8, N20) and M2a-3 (everything HTTP: N13, N14, N15 auth part, N16 sign-in part, N18, N19 non-create-org, N21, N23, probes U2/U3/U5, `.env.example` additions); §9 "Elsewhere in this spec 'M2a' means M2a-1 + M2a-2" becomes "M2a-1 to M2a-3"; the §9 "M2a-2 adds" command block splits (the `@driftguard/api test:integration` line moves to M2a-3, `@driftguard/auth test:integration` joins M2a-2); the §9 `.env.example` sentence ("M2a-2") moves to M2a-3; §0 table "Closed by": U2, U3, U5 move from "M2a" to "M2a-3"; §2 threat table "Slice" column: T6, T7, T8, T9, T11, T14, T15 (and the M2a half of T10) move from M2a to M2a-3; §8 "Slice" column: N13, N14, N15, N16, N18, N19, N21, N23 → M2a-3, N20 → M2a-2, N02 and N25 keep "M2a/b" (privilege part done in M2a-1).
