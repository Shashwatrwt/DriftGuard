# packages/db/bench: seed, benchmark and EXPLAIN (M1b-2b)

Not part of `pnpm test`, not a Turbo task, not in CI, not shipped (`tsconfig.build.json` covers `src/` only).
It needs Docker (a disposable Testcontainers `postgres:17-alpine`, removed with its volume when the run ends).

```bash
pnpm --filter @driftguard/db bench --tier S --out <file>      # ~ minutes; fast iteration
pnpm --filter @driftguard/db bench --tier M --out <file>      # tier M (5M results); tens of minutes
```

Tier L (50M results) is supported by the generator but refuses to run without `--allow-l`; it has never been run.

| Flag                 | Meaning                                                                                            |
| -------------------- | -------------------------------------------------------------------------------------------------- |
| `--tier XS\|S\|M\|L` | Data size (spec §9.1). XS exists only for the CI smoke test of the seeder.                         |
| `--samples N`        | Samples per query and org (default 500; budget verdicts need 500 or more)                          |
| `--warmup N`         | Warm-up rounds, discarded (default 50)                                                             |
| `--diag-samples N`   | Samples for the index diagnostic (default 100)                                                     |
| `--phases a,b,...`   | Any of `warm,explain,conc,cold,index,createrun,noindex` (default: all but `index`)                 |
| `--no-results-index` | Plan assertions do NOT expect `results_attempt_idx`. Default: expected (migration 0004 creates it) |
| `--seed NAME`        | Seed name; the data is a pure function of it                                                       |
| `--out FILE`         | Write the report; paths become `<repo>`/`<home>` and connection strings are redacted               |

What is measured: client wall time of `createDatabase(...).withTenant(org, repos => repos.<method>(...))` as
`driftguard_app` (RLS on), concurrency 1, queries interleaved in a seeded random order. EXPLAIN uses the SQL the
repository sends, captured through Drizzle's `logger` option in a bench-local replica of `withTenant`; nothing is timed
through the replica. Budgets (`queries.ts`, `BUDGETS_MS`) are the fixed spec §9.2 values and are not edited here.

The data is generated inside Postgres (`INSERT ... SELECT` over `generate_series`/`unnest`) as the app role; catalog
rows go through the real repositories. `db:audit` must be clean after seeding or the run aborts before measuring.
The `index` phase is historical: it needs a database **without** `results_attempt_idx` (only possible before migration
0004), creates the index itself and compares; it ran once, as Run 1 of ADR 0013. The `noindex` phase drops the index as
the very last step and re-times Q4, Q4t and Q5 at full sample count.

**Exit codes:** 0 clean; 2 if any plan assertion failed or `db:audit` found a violation (decided only after all phases
finish; an assertion never aborts a run); 1 on a harness error. At tier M, Q1 currently fails its plan assertion (it
does not use `runs_list_idx`; ADR 0013), so a full run exits 2 until that finding is explained and fixed.
Results of the M1b-2b runs: `docs/results/m1b2b-bench.txt`; pre-registered predictions: `docs/results/m1b2b-hypotheses.md`.
