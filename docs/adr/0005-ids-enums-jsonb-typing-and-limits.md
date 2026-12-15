# ADR 0005: IDs, enums, jsonb typing and tunable limits

Status: accepted (M1b-1). Spec: `docs/M1_SPEC.md` §2.3, §2.4, §2.6, D3, D6.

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
  array is rejected without recursing into it) and then for canonical size. The database `CHECK` (1 MiB of
  `jsonb::text`, which is slightly longer than canonical JSON) stays as a backstop, mapped to
  `ConstraintViolationError`.
- **Shapes are minimal on purpose.** `gate_policy` = `{schema_version: 1, on_inconclusive}`; check spec =
  `{name, kind, params}`; agent config = `{prompt, model, params, tools}`. M3 (check engine, providers) and M5
  (policy) extend them; their `schema_version` / strict parsing makes that a visible change.

## Tunable limits

All are code constants, deliberately chosen rather than measured, and may be changed with a note here.

| Limit                            | Value                        | Where               | Note                                                                                                                                                                                       |
| -------------------------------- | ---------------------------- | ------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| JSON nesting depth               | 64                           | `core/json.ts`      | Protects recursion on untrusted input.                                                                                                                                                     |
| JSON size                        | 1,048,576 bytes (canonical)  | `core/json.ts`      | Matches the database CHECK.                                                                                                                                                                |
| `repeats` per run                | 1..1,000                     | `db/limits.ts`      |                                                                                                                                                                                            |
| Planned attempts per run         | 100,000                      | `db/limits.ts`      | **Provisional. Revisit after M1b-2 measures `createRun` time at this size.** Bounds the manifest one call holds in memory and the length of one transaction.                               |
| Bind-parameter budget per INSERT | 50% of 65,535, 6 columns/row | `db/limits.ts`      | 5,461 rows per chunk. The 65,535 figure is the protocol's 16-bit parameter count; a test shows 65,535 works and 65,536 fails on Postgres 17 + node-postgres. Margin covers future columns. |
| Tags per case / tag length       | 32 / 64 chars                | `core/schemas.ts`   |                                                                                                                                                                                            |
| Page size for `runs.list`        | default 50, max 200          | `db/repo/inputs.ts` |                                                                                                                                                                                            |

## Consequences

Adding an enum value is one edit in `core` plus a new CHECK migration; forgetting either fails a test.
