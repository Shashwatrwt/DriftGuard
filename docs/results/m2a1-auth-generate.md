# M2a-1: `auth generate` check (2026-12-20)

Evidence for the spec amendment of 2026-12-20 (`docs/M2_SPEC.md` §3.1) and ADR 0015. Everything below is output from
commands that were run; nothing is quoted from memory. The check ran in a throwaway directory
(`.claude/scratch/m2a1-authgen/`, git-excluded) with its own `package.json`; the repository's `package.json` and
`pnpm-lock.yaml` were not touched (`git status --short` listed neither).

## Setup

- Node v26.15.0, npm 11.21.3. Installed in the scratch directory only, with `--ignore-scripts --save-exact`:
  `better-auth@1.7.31`, `auth@1.7.31` (the CLI; `@better-auth/cli` is deprecated, spec §0), `drizzle-orm@0.45.4`,
  `drizzle-kit@0.31.11`, `pg@8.23.1` (the same drizzle versions the repo resolves).
- Config (`auth.ts`): `drizzleAdapter(drizzle(<placeholder url>), { provider: 'pg' })`, `emailAndPassword.enabled`,
  `modelName` `auth_users` / `auth_sessions` / `auth_accounts` / `auth_verifications`,
  `advanced.database.generateId: () => randomUUID()` (a function), placeholder secret, telemetry off. No connection
  is opened.
- Command (resource-capped with `systemd-run --user --scope -p MemoryMax=2G -p MemorySwapMax=0`):
  `auth generate --cwd <scratch> --config auth.ts --output auth-schema.ts --yes`
  with `BETTER_AUTH_TELEMETRY=0`. Output: `Schema was generated successfully!`.
  The `--output` flag exists and works, which closes that half of probe U8.
- DDL: `drizzle-kit generate` on `auth-schema.ts` (scratch config, absolute paths) gave `out/0000_baseline.sql`.

## What the generator emitted (matches the source reading of `v1.7.31`)

| Point                         | Generator output                                                                                                                  |
| ----------------------------- | --------------------------------------------------------------------------------------------------------------------------------- |
| Export identifiers            | `auth_users`, `auth_sessions`, `auth_accounts`, `auth_verifications` (the `modelName`s; table names the same)                     |
| `id` and `user_id` types      | `text("id").primaryKey()`, `text("user_id")`, although `generateId` is a function (not `uuid`)                                    |
| Date columns                  | `timestamp("…")` without time zone; `createdAt` has `.defaultNow()`; `updatedAt` has `$onUpdate(() => new Date())`                |
| Foreign keys                  | `auth_sessions.user_id` and `auth_accounts.user_id` → `auth_users.id`, `onDelete: "cascade"`                                      |
| Column names                  | snake_case (`email_verified`, `created_at`, `access_token_expires_at`, …); TypeScript keys stay camelCase                         |
| Unique / indexes              | `email` and `token` `.unique()` (`auth_users_email_unique`, `auth_sessions_token_unique`); indexes `auth_sessions_userId_idx`, `auth_accounts_userId_idx`, `auth_verifications_identifier_idx` |
| Relations                     | also emits `relations(...)` (not DDL; not committed; note the generator's pluralisation `auth_sessionss`)                         |
| Defaults of `updated_at`      | `DEFAULT now()` on `auth_users` and `auth_verifications` only; none on sessions and accounts                                      |

## Diff against the committed migration

`diff out/0000_baseline.sql packages/db/drizzle/0005_m2a1_auth_schema.sql` printed exactly the lines below; no other
line differs (foreign keys with `ON DELETE cascade`, unique constraints and the three index names are identical).

- `"id" text` → `"id" uuid` (4 tables) and `"user_id" text` → `"user_id" uuid` (2 tables): **deviation 1**.
- every `timestamp` → `timestamp with time zone` (12 columns): **deviation 2**.
- **Deviation 3** (`ON DELETE CASCADE`) is not a difference from the generator: the generator emits CASCADE; it
  deviates from M1 D5 (RESTRICT) and is declared in `GLOBAL_TABLES`.

## Decision gate

The output matched the source reading on every point that carries the three decisions, so the work continued. The
drift test in M2a-2 compares generator output with the committed schema and must allow exactly these deviations.

## Not established by this check

- That the Drizzle adapter finds tables by these export identifiers at runtime (source read only; M2a-2).
- UUIDv7 generation end to end (U1; M2a-2). This run proves the type the generator would write, not what sign-up writes.
- The final column-level grants (U8; M2a-2).
