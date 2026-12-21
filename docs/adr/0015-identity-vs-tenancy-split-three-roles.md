# ADR 0015: identity is global and apart from tenancy; three database roles

Status: accepted (M2a-1). Spec: `docs/M2_SPEC.md` §3.1, §3.2, D-M2-7, and the amendment of 2026-12-20 at the end of
§3.1. Evidence for the generator facts below: `docs/results/m2a1-auth-generate.md`.

## Context

M2 adds sign-in. Better Auth stores **plaintext session tokens** and password hashes (spec §0, source at
`v1.7.31`). M1's tenant model has exactly one application role, `driftguard_app`, that every tenant query runs as.
If that role could read the identity tables, any tenant-code bug or SQL injection in a tenant query would become
session takeover. Users also belong to no single org, so identity cannot carry an `org_id`.

## Decisions

1. **Identity is global, memberships are tenant data.** The four Better Auth tables (`auth_users`,
   `auth_sessions`, `auth_accounts`, `auth_verifications`) have no `org_id`. M2b's `memberships` table links a user
   to an org and is the only place a role lives. `GLOBAL_TABLES` (`test/harness/tables.ts`) registers every
   table without `org_id`, with a justification, its RLS mode, its policy names and its foreign keys. The tenant
   meta-tests exempt exactly those tables from the tenant rules and compare each with its declaration; a table with
   no `org_id` that is not registered fails CI (a canary test creates one and expects it to be reported).
2. **Three roles, one migration history.**

   | Role               | Purpose                              | On `auth_*`                                                                   | On tenant tables |
   | ------------------ | ------------------------------------ | ----------------------------------------------------------------------------- | ---------------- |
   | `driftguard_owner` | migrations, tamper tests, `db:audit` | owns them                                                                     | owns them        |
   | `driftguard_app`   | all tenant work                      | **none** (M2c adds a column `SELECT` on `auth_users`)                         | M1 matrix        |
   | `driftguard_auth`  | Better Auth only (M2a-2)             | table-level `SELECT/INSERT/UPDATE` (+ `DELETE` on sessions and verifications) | **none**         |

   `driftguard_auth` is `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE NOREPLICATION`, owns nothing, and is
   created by `db:bootstrap` from `AUTH_DB_PASSWORD`. Quoting is done server-side with `format()` like the app role.

3. **`REVOKE ALL ... FROM driftguard_app` on the four tables, in migration 0006.** `db:bootstrap` runs
   `ALTER DEFAULT PRIVILEGES ... GRANT SELECT, INSERT ON TABLES TO driftguard_app` (M1 V12), so without the REVOKE the
   app role would hold `SELECT` on `auth_sessions` the moment migration 0005 creates it. The REVOKE is the control
   that matters here; the privilege snapshot and the negative tests prove it on every table. The auth role gets **no
   default privileges**: its grants are explicit and repeated per table, like migration 0002.
4. **RLS on `auth_users` only, with `FORCE`.** One permissive policy `auth_role_all` for `driftguard_auth`,
   `USING (true) WITH CHECK (true)`, so the auth role's access is a policy, not a bypass. `FORCE` follows M1 D20 and
   binds a non-bypass owner. Any other role with a `SELECT` grant sees no row until it has its own policy (M2c adds
   the co-member policy); a test grants the app role `SELECT` as the owner, shows zero rows, and reverts. The other
   three tables are protected by privileges alone, as the spec says.
5. **The schema is exported only as the `@driftguard/db/auth-schema` subpath.** It is not in the package root or in
   `schema/index.ts`; the M1 rule "no raw schema export" stands for everything else. `appBoundary` already rejects
   any `@driftguard/db/*` import outside the db package; the single allowed importer (`packages/auth`) is added
   with that package in M2a-2.
6. **RLS, `FORCE`, the policy, the REVOKE and the grants are hand-written SQL (migration 0006), not Drizzle.**
   Drizzle 0.45 cannot express `FORCE` (ADR 0008), and keeping policies out of `schema/auth.ts` keeps that file
   comparable, line for line, with `auth generate`. Migration 0005 is `drizzle-kit generate` output.

## Deviations from `auth generate` (the complete list; M2a-2's drift test allows these and nothing else)

`auth@1.7.31` was run against a throwaway config (Drizzle adapter, provider `pg`, `generateId` a function, model names
`auth_users` and so on). Its output was compared with the committed schema and with migration 0005
(`docs/results/m2a1-auth-generate.md`). The committed schema equals it except:

1. **`uuid` ids and `user_id` foreign keys, no database default.** The generator emits `text` for all of them when
   `generateId` is a function; only the string `"uuid"` gives `uuid`, with a `gen_random_uuid()` (v4) default.
   `memberships.user_id` is a `uuid` foreign key (spec §3.3) and ids are UUIDv7 (ADR 0005). UUIDv7 values come from
   `advanced.database.generateId` in M2a-2; **that sign-up writes them into all four tables is probe U1 and stays open
   until then**. Until then only the column type is established.
2. **`timestamptz`** instead of `timestamp` (M1 convention 5). Better Auth writes JavaScript `Date` values;
   `timestamp` without a zone would store them in the driver's local time.
3. **`ON DELETE CASCADE`** for `auth_sessions.user_id` and `auth_accounts.user_id`, as generated, against M1 D5
   (`RESTRICT` everywhere). Declared in `GLOBAL_TABLES`. It is inert today: only the owner role can delete from
   `auth_users`. A user's sessions and credentials have no meaning without the user.

## Rejected alternatives

- **One role for the app and for Better Auth** (spec D-M2-7). Simpler (one pool, one bootstrap step), but a tenant
  bug could read plaintext session tokens. Cost of the split: two pools and one more bootstrap secret.
- **Better Auth in its own PostgreSQL schema** (`auth.*`), with `USAGE` on the schema as the barrier. A stronger
  boundary than table grants, and it removes the default-privilege hazard. Rejected for now because `memberships.user_id`
  and M2c's co-member read from the app role cross the schema boundary, it adds a drizzle-kit multi-schema setup, and
  the spec fixes the table names in `public`. This is my reasoning for this slice, not something the spec evaluated;
  revisit if a second global table family appears.
- **`text` ids exactly as generated.** Keeps "schema equals generator output" literally true, but breaks the `uuid`
  foreign key from `memberships` and the UUIDv7 convention.
- **Leaving `auth_users` without RLS** and relying on privileges alone. Rejected: M2c gives the app role a column
  `SELECT` on it, and RLS is what limits that to co-members.

## Consequences and what is not established

- `db:bootstrap` fails until `AUTH_DB_PASSWORD` is set; `db:migrate` before bootstrap fails with "role does not
  exist" (as for 0002). `.env.example` has placeholders only.
- **Open, assigned to M2a-2:** the final column-level grants of `driftguard_auth` (probe U8: which columns Better
  Auth really writes); U1 (UUIDv7 generation end to end); whether the Drizzle adapter finds tables by the
  generator's export identifiers when `modelName` is custom (source read, not run); case-sensitivity of
  `auth_users_email_unique` against Better Auth's email normalisation.
- A column-level or table-level change to these grants needs a new forward-only migration, never an edit of 0006.

## Update (M2a-2): the open items above, as measured

Evidence: `docs/results/m2a2-probes.md` and `docs/results/m2a2-probes-run.txt`.

- **U1 (UUIDv7):** confirmed for `auth_users`, `auth_accounts` and `auth_sessions` (id and user_id). The email flows
  never write `auth_verifications` (tokens are JWTs); UUIDv7 there is proven only via the adapter's create-verification
  path. Decision 1 stands; any spec wording that says sign-up writes all four tables is wrong.
- **U8 (grants):** migration 0007 narrows UPDATE to column level on `auth_users` (`email_verified`, `updated_at`) and
  `auth_sessions` (`expires_at`, `updated_at`). INSERT stays table-level: Drizzle lists every column in each INSERT, so
  a column-level INSERT grant would equal the full column list and narrow nothing. UPDATE on `auth_accounts` and all
  privileges on `auth_verifications` are unchanged and await an owner decision.
- **modelName lookup:** the adapter finds the four tables by `modelName`; no warnings logged.
- **Email case:** Better Auth lower-cases emails on sign-up and sign-in, so the application path is safe. The DB
  constraint `auth_users_email_unique` is case-sensitive; a `lower(email)` unique index is not added (owner decision).
- **Sign-up atomicity:** `transaction: true` on the adapter is required; the control run with `false` left an orphan user.

## Update (M2a-3): the HTTP edge, as measured

Evidence: `docs/results/m2a3-probes.md` and `docs/results/m2a3-probes-run.txt`.

- **Client address.** Better Auth reads only `x-driftguard-client-ip`. `apps/api` deletes any inbound value and sets it
  from `req.ip` (Express `trust proxy` = `TRUST_PROXY_HOPS`, default 0, falling back to the socket address). Rejected:
  letting Better Auth read `x-forwarded-for` itself, because a client can then rotate the value and never hit the
  limiter. The limiter map is process-global and keyed `ip|path`; N26 shows a spoofed header is limited by the real
  address and a second real address is unaffected.
- **Allowlist.** Six (method, path) pairs, compared on the raw `req.url` path. Better Auth resolves dot segments (a
  sabotage run reached sign-up through `/api/auth/./sign-up/email`), so anything that is not byte-identical to a literal
  fails closed. The other 26 endpoints Better Auth serves (probe U4), including `POST /get-session`, answer 404.
- **Two layers of CSRF defence, neither redundant.** Better Auth's own check refuses cross-site sign-in and sign-up even
  without a cookie, but not sign-out or send-verification-email, and nothing on header-less requests. Our guard covers
  those and requires JSON. Better Auth's check is off by default when `NODE_ENV=test`; `buildAuthOptions` now sets
  `advanced.disableOriginCheck: false` so tests exercise it.
- **U2, U3, U5.** Sign-in failures are uniform (401) except a correct password on an unverified account (403, visible
  only to the password holder). Database hooks fire on success paths only, so login events come from the Express wrapper.
  Custom rate-limit rules replace the built-in ones (5 per 600 s observed for sign-up and send-verification-email).
- **Grants (migration 0007).** No `42501` in any exercised flow. No widening proposed.
- **Still not established:** behaviour behind more than one proxy hop; retention of the client IP in logs (personal
  data); password-reset and other endpoints (not exposed).

## Update (fix/test-stability): one DriftGuard database per cluster

`driftguard_owner`, `driftguard_app` and `driftguard_auth` have fixed names and are **cluster-wide**, so a PostgreSQL
cluster supports one DriftGuard database. `db:bootstrap` re-asserts both login roles with the passwords it is given: a
second DriftGuard database on the same cluster would silently overwrite the first one's role passwords, and two
bootstraps of different databases at the same time can fail with `tuple concurrently updated`. `bootstrap()` serialises
concurrent runs against one database only; the test harness, the one place that puts many databases on one cluster,
serialises its own. Decision and evidence: [ADR 0019](0019-bootstrap-serialisation.md).
