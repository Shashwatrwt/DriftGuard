# ADR 0008: Drizzle release line and custom migrations

Status: accepted (M1a). Spec: `docs/M1_SPEC.md` §7, D20.

## Decision

- Use the **stable** line: `drizzle-orm` ~0.45.4 and `drizzle-kit` ~0.31.11 (npm `latest` on 2026-12-14),
  not the 1.0 release candidate that the current docs site describes (`pgTable.withRLS`, `.enableRLS()`
  deprecated). Coding to the docs against the stable package would not compile.
- Migrations are committed SQL under `packages/db/drizzle/`, forward-only (no down migrations).
  - `0000` (custom): `app_current_org()`. Must come first because the policies reference it.
  - `0001` (generated): tables, constraints, indexes, `ENABLE ROW LEVEL SECURITY` and the policies, from the
    Drizzle schema (`.enableRLS()`, `pgPolicy`).
  - `0002` (custom): `FORCE ROW LEVEL SECURITY` and grants. Drizzle 0.45 has no API for `FORCE` or for
    column-level grants.
- Generated files are reviewed by hand before they are committed. Until M1 merges, `0000`–`0002` may be
  regenerated; afterwards a merged migration file is immutable.
- CI gate `pnpm --filter @driftguard/db db:check`: `drizzle-kit check` (history consistency) **and** a
  `generate` that must produce no diff (proves schema and migrations agree; `check` alone does not). Shown to
  fail when a column is added to the schema without a migration.

## Consequences

- Drizzle applies all pending migrations in **one transaction**, so `CREATE INDEX CONCURRENTLY` can never be
  in a Drizzle-applied file. Indexes in M1 are on empty tables. Later concurrent builds are a separate,
  hand-run step recorded in an ADR at that time.
- Migrating to the v1 line later needs a deliberate migration; the RC may change before release.
- pnpm 12 refuses to install when dependency build scripts are neither allowed nor denied. They are denied
  explicitly in `pnpm-workspace.yaml` (`allowBuilds`: esbuild, protobufjs, ssh2, cpu-features); nothing runs.
