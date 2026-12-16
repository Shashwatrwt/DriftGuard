# ADR 0005: IDs, enums, jsonb typing and tunable limits

Status: accepted (M1b-1); the jsonb size limit was corrected in M1b-2a (see "Correction" below). Spec:
`docs/M1_SPEC.md` §2.3, §2.4, §2.6, D3, D6.

## Decision

- **IDs** are UUIDv7 generated in the application (`uuid` package). Postgres 17 has no `uuidv7()`. Time-ordered
  ids keep inserts into the biggest tables index-local, and the caller owns the id, which makes retries
  reusable. Rejected: v4 (fragments B-trees), `bigint` identity (enumerable, database-owned).
- **Enums** are `text` + `CHECK`. `packages/core` exports each value list once (`GATE_MODES`, `RUN_STATUSES`, ...);
  the TypeScript union and the Zod enum are derived from it, and an integration test compares every enum-style
  `CHECK` in the catalog with it in both directions (a new enum CHECK without a union and Zod enum fails the
  test). Rejected: Postgres `ENUM` (values cannot be removed or renamed painlessly).
- **jsonb** columns have Zod schemas in `packages/core` (`boundedJsonSchema`, `gatePolicySchema`,
  `caseCheckSchema`, `agentConfigSchema`, `tagsSchema`), validated at the repository boundary, `.strict()` so a
  typo cannot silently change a content hash. Untrusted JSON is checked for depth first (so a hostile deep
  array is rejected without recursing into it) and then for canonical size and for the size of its `jsonb::text`
  form. The database `CHECK` (1.5 MiB of `jsonb::text`) stays as a backstop, mapped to
  `ConstraintViolationError`. ~~"1 MiB of `jsonb::text`, which is slightly longer than canonical JSON"~~ was
  wrong; see the correction.
- **Shapes are minimal on purpose.** `gate_policy` = `{schema_version: 1, on_inconclusive}`; check spec =
  `{name, kind, params}`; agent config = `{prompt, model, params, tools}`. M3 (check engine, providers) and M5
  (policy) extend them; their `schema_version` / strict parsing makes that a visible change.

## Tunable limits

All are code constants, deliberately chosen rather than measured, and may be changed with a note here.

| Limit                            | Value                         | Where                                                 | Note                                                                                                                                                                                       |
| -------------------------------- | ----------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| JSON nesting depth               | 64                            | `core/json.ts`                                        | Protects recursion on untrusted input.                                                                                                                                                     |
| JSON size (policy)               | 1,048,576 bytes (canonical)   | `core/json.ts`                                        | Checked at the boundary. NOT what the database CHECK measures (see "Correction").                                                                                                          |
| JSON size (database backstop)    | 1,572,864 bytes of jsonb text | `core/json.ts`, `db/schema/common.ts`, migration 0003 | 1.5 MiB. Also checked at the boundary by `jsonbTextBytes`, so the CHECK refuses only writers that bypass the repositories.                                                                 |
| `repeats` per run                | 1..1,000                      | `db/limits.ts`                                        |                                                                                                                                                                                            |
| Planned attempts per run         | 100,000                       | `db/limits.ts`                                        | **Measured in M1b-2b, kept at 100,000 (ADR 0013).** Bounds the manifest one call holds in memory and the length of one transaction.                                                        |
| Bind-parameter budget per INSERT | 50% of 65,535, 6 columns/row  | `db/limits.ts`                                        | 5,461 rows per chunk. The 65,535 figure is the protocol's 16-bit parameter count; a test shows 65,535 works and 65,536 fails on Postgres 17 + node-postgres. Margin covers future columns. |
| Tags per case / tag length       | 32 / 64 chars                 | `core/schemas.ts`                                     |                                                                                                                                                                                            |
| Page size for `runs.list`        | default 50, max 200           | `db/repo/inputs.ts`                                   |                                                                                                                                                                                            |

## Correction (M1b-2a): the size CHECK measured the wrong thing

M1b-1 said the CHECK was "1 MiB of `jsonb::text`, slightly longer than canonical JSON" and that the limit
"matches the database CHECK". Both were wrong, and the plan's requirement "1 MiB at the limit round-trips"
failed: a value the boundary accepted (1 MiB of compact JSON) was refused by the CHECK. Probed on
PostgreSQL 17 (`docs/results/m1b2a-probes.txt`, probes 2 and 3):

- `jsonb::text` prints a space after every `,` and `:`: up to **1.5×** the compact size for structure alone
  (`[0,0,...]`: 2 bytes per element compact, 3 as text).
- `jsonb::text` prints numbers **in full, without an exponent**: `1e300` is 6 compact bytes and 301 text bytes,
  `5e-324` is 326. Any JavaScript double expands at most about 54×, so the text size is not bounded by a multiple
  of the compact size.

**Decision.** The policy limit stays 1 MiB of canonical JSON, checked at the boundary. The CHECK becomes a
**1.5 MiB `octet_length(col::text)` backstop** (migration 0003: drop and re-add the three constraints as `NOT VALID`,
then `VALIDATE`; relaxing a limit cannot invalidate a row). The boundary also computes the text form
(`jsonbTextBytes`, `packages/core/src/jsonb-text.ts`) and refuses a value over 1.5 MiB with a `ValidationError`.
Structure alone cannot exceed 1.5× of 1 MiB, so only number-heavy values are affected by the second check. A
parity test (`jsonb-text-parity.test.ts`) compares the emulation with PostgreSQL on edge cases, every ASCII
character and thousands of random documents; if Postgres ever prints differently, that test fails, and a drift that
slips through still surfaces as a typed `ConstraintViolationError`, never as a raw error or silent corruption.

**Consequences.** A payload of many large-exponent numbers has a smaller effective limit (5,190 copies of `1e300`
fit, 5,191 do not). The emulation is code that must track PostgreSQL's output format (stable for a very long
time, but not a contract). The CHECK still renders `col::text` for every write: a raw writer that bypasses the
boundary can make Postgres build up to about 45 MB of text for a 1 MiB document (124 ms measured), and, in
theory (not measured), up to Postgres's 1 GB allocation limit, which I expect to end in an error and not a crash.

**Rejected alternatives.**

- **`CHECK (pg_column_size(col) <= N)`** as an O(1) backstop. Measured: bounded (at most 6.000× the compact size,
  plus at most 14 bytes, over 38 document shapes and 4,000 random documents), so `N = 6 MiB + 64` would never
  refuse valid input. But the measure is **not deterministic**: the same value reports 6,291,452 bytes as a fresh
  `INSERT`/`UPDATE`, 117,741 stored with pglz, 98,455 with lz4 and 6,291,448 stored uncompressed. `INSERT … SELECT`
  from a compressed row, `UPDATE` of another column and `VALIDATE CONSTRAINT` judge the stored (smaller) size, so
  the backstop is bypassable through a staging table and its verdict depends on the compression method. It is
  also 6× loose for strings (a 6 MB string passes it).
- **Redefine the policy as the text size** (no migration). Contradicts the plan: a 1 MiB object would not fit.
- **Forbid exponent-form numbers.** Rejects legitimate values (`1e-7` epsilons) to avoid an emulation.
- **A size column written by the repository.** A raw writer can lie, so the database would not be a backstop.

## Consequences

Adding an enum value is one edit in `core` plus a new CHECK migration; forgetting either fails a test.
