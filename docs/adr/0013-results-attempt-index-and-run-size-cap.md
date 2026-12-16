# ADR 0013: `results (org_id, attempt_id)` index, the 100,000 planned-attempt cap, and what M1b-2b measured

Status: accepted (M1b-2b). Spec: `docs/M1_SPEC.md` §5, §9, §14. Pre-registered predictions:
`docs/results/m1b2b-hypotheses.md` (committed before any M run, not edited after). Raw output, every number below:
`docs/results/m1b2b-bench.txt` (PART 1 = Run 1, PART 2 = Run 2, PARTS 3–6 = sabotage and trust checks).

## Context

ADR 0011 predicted that Q4/Q5 could miss their budgets because no index serves `results.attempt_id` and named
`results (org_id, attempt_id)` as the fix. ADR 0005 left `MAX_PLANNED_ATTEMPTS = 100_000` provisional until
`createRun` was measured at that size. The §9.2 budgets are fixed and were not changed.

Setup: one laptop (i7-14700HX, 4 logical cores and 7.6 GiB as seen by WSL2, Docker Desktop), a disposable
Testcontainers `postgres:17-alpine` (17.12) at image defaults (`shared_buffers` 128 MB, `work_mem` 4 MB, `jit` on).
Everything is timed through the real `createDatabase().withTenant` and repository methods as `driftguard_app` with
RLS active, concurrency 1, nearest-rank percentiles. Tier M: one large org (200 runs of 1,000 cases × 5 repeats × 5
checks, plus 20,000 one-case runs, so its project holds 20,200 runs) and 20 small orgs; **5,110,000 results and
1,050,000 attempts in total** (5,000,000 base + 90,000 small orgs + 20,000 supplement; the supplement exists so that
Q1 and Q2 are validated at 20,200 runs, not 200). `db:audit` reported 0 violations after seeding and at the end of
both M runs. The same seed gave identical fingerprints in both runs. Power state and idle load were confirmed by the
user, not detected.

## Decisions

1. **Add `results_attempt_idx` on `(org_id, attempt_id)`** (migration `0004_results_attempt_idx.sql`, a plain
   `CREATE INDEX`). **Both reasons from the pre-registered rule applied:**
   - **Reason A (it fixes a budget miss).** Without the index, Q4, Q4t and Q5 all missed 300 ms at both 100 and 500
     samples; with it, all three pass (tables below). Q4 and Q4t were within 20% of the budget at the 100-sample
     diagnostic (347 and 350 ms), so by the rule they were extended to 500 samples before being relied on (328 and
     330 ms, still misses); the decision itself rests on Q5, which was 2.4× over budget in the diagnostic and is not
     near the band.
   - **Reason B (§5 FK-index policy).** The FK `results (org_id, attempt_id) → run_attempts` had no usable index,
     which the policy forbids for a table above 1M rows. A new test, `fk-index-policy.test.ts`, asserts that every FK
     on `run_attempts` and `results` is covered by a valid, non-partial btree index led by the FK columns; it failed
     before 0004 on exactly this one FK and passes after.
2. **Keep `MAX_PLANNED_ATTEMPTS = 100_000`.** All three pre-registered cap conditions pass for the worst of five runs
   in each shape (table below). The margin on wall time is thin (see "Limits"), and the comment in `limits.ts` says so.
3. **Keep the Q1 plan assertion fatal.** Q1 does not use `runs_list_idx` at tier M (see "Q1 finding"). Its budget
   passes with a wide margin, so this is a plan-shape finding, not a budget miss. The bench therefore exits 2 today;
   that is deliberate and is not to be silenced by loosening the assertion.

## Results

### Budgets (warm, large org, p95 of client wall time, n = 500 after 50 warm-up rounds; Run 2, with the index)

| Query            | Budget | p95 (ms) | Verdict |
| ---------------- | ------ | -------- | ------- |
| Q2 baseline      | 50     | 4.07     | PASS    |
| Q1 run list      | 100    | 12.9     | PASS    |
| Q4 per-case      | 300    | 21.6     | PASS    |
| Q4t tag-filtered | 300    | 6.32     | PASS    |
| Q5 paired        | 300    | 49.6     | PASS    |

Why warm: the budgets describe steady-state serving with a cached working set (§9.2). Cold numbers are in the raw
file, taken after a container restart before each series; they are **not** meaningfully colder here (Q4 large p95
21.1 ms cold vs 21.6 ms warm) because the Docker VM's page cache survives a container restart, so they are a lower
bound on true cold latency and say nothing about a cold disk.

### Without the index (same data; the evidence for reason A)

| Query | n=100 diagnostic, Run 1 (ms) | n=500, last step of Run 2, index dropped (ms) | Budget 300 ms |
| ----- | ---------------------------- | --------------------------------------------- | ------------- |
| Q4    | 347.4                        | 327.9                                         | MISS          |
| Q4t   | 349.9                        | 329.5                                         | MISS          |
| Q5    | 736.6                        | 654.3                                         | MISS          |

Plans: a Seq Scan of the 5.1M-row `results` (about 290 ms of a 366 ms Q4) under a hash join.

### Cost of the index (Run 1, single measurements, this laptop)

- Size: 89,292,800 B, 13% of the 678,944,768 B heap; all indexes on `results` grow 17.9% (790,036,480 → 931,209,216 B). Build: 2.5 s.
- Bulk `INSERT … SELECT` of 250,000 rows (5 repetitions): p50 45,082 → 43,542 rows/s (−3.4%); WAL 457.8 → 528.4 B/row (+15.4%).
- Single-row `results.insert` through the repository (1,000 samples): p50 0.90 → 0.91 ms.
- Parent-row delete check on `run_attempts` as owner (5 reps): 218.9, 171.1, 180.1, 179.0, 180.4 ms without the
  index; 0.73, 0.27, 0.29, 0.24, 0.23 ms with it. (This is the FK path only; it is not experiment E5.)
- Seeding the 200 large runs took 203.6 s (Run 1, index built afterwards) and 209.5 s (Run 2, index maintained during
  the load): one sample each, so +3% is within what I would expect from noise.

### Competing alternative, timed: add `scorer_kind = 'check'` to Q4

Rejected, but the measurement supports the pre-registered expectation that it is a cheaper fix for Q4. Q4 with the predicate, using
the existing partial unique index and no new index: **p95 23.9 ms** (n=100, interleaved in the same container),
against 23.3 ms with the new index (n=100) and 347 ms without either. For Q4 alone it is as good and costs no
storage. I still chose the index because: the predicate fixes only queries that carry it, and I timed only Q4, not
Q4t, Q5, Q14 or `results.listByAttempt` (the last two have no `check_name` at all); it would change five
repository queries instead of adding one index; it does nothing for the FK-delete path (180 ms → 0.25 ms above);
and `scorer_kind` is a single-value CHECK today, so a future `'rubric'` value (M4) would make the predicate mean
something different. If the 89 MB or the write cost matter later, this alternative is the first to revisit.

### createRun at 100,000 planned attempts (Run 2, M-sized tables, 5 runs per shape)

| Shape                        | Worst wall | Worst RSS growth | Worst concurrent Q2 probe p95 | Cap rule |
| ---------------------------- | ---------- | ---------------- | ----------------------------- | -------- |
| A: 1,000 cases × 100 repeats | 9.58 s     | 241 MB           | 5.4 ms (baseline 4.26 ms)     | PASS     |
| B: 20,000 cases × 5 repeats  | 8.18 s     | 148 MB           | 4.5 ms (baseline 4.26 ms)     | PASS     |

Thresholds (fixed in advance): wall < 10 s, RSS growth < 500 MB, Q2 probe p95 ≤ 50 ms on the same 4-connection pool.
Runs 2–5 of shape A took 7.90–8.50 s; run 1 took 9.58 s with 306 MB of WAL (about 55 MB for the others) and a 241 MB RSS
rise. I did not investigate why the first run is slower (a checkpoint or a cold heap are guesses, not findings).
`heapUsed` growth after `gc()` reached 283 MB (A) and up to 495 MB (B, run 3): RSS growth is smaller after the first
run because V8 keeps pages it already reserved, so the RSS criterion understates later runs; 495 MB of live heap
for one call is the figure to weigh if the process has a memory limit near 512 MB.

### Q1 finding (the fatal plan assertion)

At tier M, Q1 (cursor and first page) plans a `Seq Scan` on `runs` with a top-N heapsort (about 7 ms at 10,970 of
20,400 rows), not `runs_list_idx`. With `SET LOCAL enable_seqscan = off` the planner uses a Bitmap Index Scan on
`runs_list_idx` and still sorts (12.7 ms), and for a small org the plan is an Index Scan **with a Sort above it**: in
every Q1 plan the Sort sits above the `Result (One-Time Filter: app_current_org() = …)` node that RLS adds. So the
index order is not being used to satisfy `ORDER BY … LIMIT`, and Q1's cost grows with the rows in the project that
match the cursor, not with the page size. Suspected cause: the RLS gating node; **not tested.** E6 (owner role vs
app role) is the experiment that would test it. Rough extrapolation only, not measured: if the cost stays linear,
about 10× more runs in one project would be near 70 ms and the 100 ms budget would be crossed somewhere
around 150,000 runs in one project. A fix would be a change to the query or the policy, so I propose it and
implement nothing here.

## Pre-registered predictions against measurements

The mechanism was right (no usable index on `attempt_id`, so a scan of `results`) and the magnitudes were not.
Ranges are from `docs/results/m1b2b-hypotheses.md`; p95 in ms.

| Prediction                                | Predicted  | Measured                         | Verdict                                    |
| ----------------------------------------- | ---------- | -------------------------------- | ------------------------------------------ |
| Q4 without index misses                   | 400–1,200  | 327.9 (n=500)                    | Miss confirmed; value too high             |
| Q4t without index misses                  | 400–1,200  | 329.5 (n=500)                    | Miss confirmed; value too high             |
| Q5 without index misses                   | 800–2,400  | 654.3 (n=500)                    | Miss confirmed; value too high             |
| Q14 without index                         | 400–1,200  | 349.4 (n=100)                    | Value too high                             |
| `listByAttempt` without index             | 400–1,200  | 219.9 (n=100)                    | Value too high                             |
| Small-org Q4 without index, same Seq Scan | 400–1,200  | 123.7 (n=100)                    | **Wrong**, see F3 below                    |
| Q4 with index                             | 30–150     | 21.6                             | Passes; faster than predicted              |
| Q4t with index                            | 30–150     | 6.32                             | Passes; faster than predicted              |
| Q5 with index                             | 60–300     | 49.6                             | Passes; faster than predicted              |
| Q14 with index                            | 5–40       | 6.66                             | In range                                   |
| `listByAttempt` with index                | 1–5        | 1.56                             | In range                                   |
| Q1 / Q2 unchanged, index scans            | 3–15 / 1–8 | 12.9 / 4.07; Q2 index scan       | Latency in range; **Q1 not an index scan** |
| Small-org Q4 with index                   | 1–10       | 2.60                             | In range                                   |
| Timed `scorer_kind` variant of Q4 passes  | 30–150     | 23.9 (n=100)                     | Passes; faster than predicted              |
| createRun wall time                       | 2–8 s      | 7.90–9.58 s (A), 8.06–8.18 s (B) | **Above the range**                        |
| createRun RSS growth                      | 100–300 MB | 14–241 MB (A), 21–148 MB (B)     | In or below range                          |
| Probe p95 near baseline                   | —          | 4.3–5.4 ms vs 4.26 ms            | Confirmed                                  |

Falsifiers (from the hypotheses file):

- F1 (Q4 without index ≤ 300 ms): **not triggered** (327.9 ms), by a margin of 9%.
- F2 (Q4 with index > 300 ms): not triggered.
- F3 (small-org Q4 without index much faster than large-org): **triggered.** 123.7 vs 347.4 ms (n=100). The small-org
  plan was a Nested Loop that re-scans the org's results through the primary key for each of the run's attempts
  (217,653 rows removed by the join filter), not a Seq Scan of the whole table: its cost grows with the attempts in the run
  times the results in the org, a different failure shape from the large org's.
- F4 (Q5 with index > 300 ms while Q4 passes): not triggered.
- F5 (Q1 or Q2 not an index scan, or over budget): **triggered for Q1's plan shape**, not for its budget.
- F6 (any plan assertion fails): **triggered** by Q1 only. In addition, the non-fatal "estimate within 10×" finding
  fired for Q4, Q4t, Q5 and Q14 in Run 2 (for example `Index Scan on results estimated 1 rows, actual 4,750`): the
  planner underestimates the rows per attempt join by orders of magnitude. The plans are still good at M, but the
  estimate is not something to rely on when the data shape changes.

## Trust checks

- `db:audit` clean after seeding and at the end of both M runs; the XS-tier seeder test runs the same audit in CI.
- Sabotage in a copy outside the repo (deleted afterwards): the failed-assertion set of an unpatched S baseline is
  the two Q1 lines. Dropping `results_attempt_idx` adds 10 failures (index + Seq Scan on `results`, for Q4, Q4t, Q5,
  Q14, `results.listByAttempt`); dropping `runs_baseline_idx` adds 2 (Q2). At tier S the latency budgets still pass
  in all three runs and Q2's latency did not change (2.20 → 1.84 ms), so **at S only the plan assertions detect these
  regressions.** At M the missing `results` index is also visible in latency (table above).

## Limits and what is not claimed

- One machine, one seed, concurrency 1 for the budgets (4 workers reported separately: Q5 p95 101 ms, Q4 42 ms,
  Q1 27.6 ms, not budgeted). The spread is run-to-run noise here, not a confidence interval for other hardware.
- Q1 and Q2 are validated at 20,200 runs in one project, not more. The Q1 plan finding above says why that number matters.
- `shared_buffers` stays at the 128 MB image default, so warm numbers partly measure the VM's page cache.
- The createRun wall-time margin on shape A is 4% (9.58 s vs the 10 s threshold I set myself; 10 s is not a spec
  number). On slower hardware, such as a CI runner, the cap may need to come down or the threshold be re-set.
- Migration 0004 is a plain `CREATE INDEX`, which blocks writes to `results` while it builds (2.5 s at 5.1M rows
  here) and runs inside the migration transaction. Acceptable before any deployment; a populated production table
  would want `CREATE INDEX CONCURRENTLY` outside the migration tool.
- **Experiments still OPEN** (nothing is ticked): E1 (drop each secondary index in turn), E3 (Q6 `DISTINCT ON` vs a flag),
  E5 (parent-delete check cost for unindexed `agent_versions`/`datasets` FKs), E6 (RLS overhead; now has a concrete
  question, the Q1 finding). E2 and E7 were not triggered, because Q4, Q4t and Q5 pass with the index. E4 is partial:
  only `results` with and without the new index, not `run_attempts` or the other tables.
- Tier L (50M results) is supported by the generator and was not run.

## Rejected alternatives

- `scorer_kind = 'check'` predicate in Q4 and relatives instead of an index: see above; first to revisit if the
  index's cost matters.
- A covering index `(org_id, attempt_id) INCLUDE (check_name, status, score)`: not measured, because the plain index
  already passes every budget with margin; it would be the next step if Q5 ever misses.
- Denormalising per-case aggregates (E2): not triggered.
- Lowering the cap: not supported by the measurement; revisit with different hardware, not before.
