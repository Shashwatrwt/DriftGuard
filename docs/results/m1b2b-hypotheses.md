# M1b-2b hypotheses (written 2026-12-16, before any benchmark data exists)

Status: **pre-registration.** Nothing here is a result. Every figure below is a prediction made from arithmetic and
assumptions about this laptop (WSL2, 4 cores, 7.6 GiB RAM, Docker Desktop), recorded so that the measurements can prove
me wrong. When the measurements arrive, `docs/results/m1b2b-bench.txt` holds the data and ADR 0013 compares each
prediction with what was measured, including the misses. This file is not edited after the first M run; corrections go
into the ADR.

Spec: `docs/M1_SPEC.md` §5, §9, §14. Budgets (fixed, §9.2; not changed here): Q2 p95 ≤ 50 ms, Q1 ≤ 100 ms,
Q4 ≤ 300 ms, Q4t ≤ 300 ms, Q5 ≤ 300 ms, measured warm at tier M on the largest org as `driftguard_app` with RLS active.

## 1. What is being decided

1. Does `results` need an index on `(org_id, attempt_id)`? (§14 checklist; ADR 0011 names it as the fix for a Q4/Q5 miss.)
2. Does `MAX_PLANNED_ATTEMPTS` stay at 100,000? (ADR 0005: provisional until createRun is measured at that size.)

## 2. Mechanism hypothesis for (1)

The only existing index containing `results.attempt_id` is the partial unique index
`results_org_attempt_check_unique (org_id, attempt_id, check_name) WHERE scorer_kind = 'check'`. Q4 (and Q4t, Q5, Q14,
`results.listByAttempt`) join `results` to `run_attempts` on `(org_id, attempt_id)` and do not mention `scorer_kind`. The
planner proves a partial-index predicate only from the query's own quals, not from the table's CHECK constraint
(`results_scorer_kind_check`), so I predict it will not use that index for these queries and will read `results` with a
(parallel) sequential scan filtered by `check_name` and `status`.

If the mechanism is right, cost scales with the whole `results` table, not with the 25,000 rows of the requested run, and
the same query on a **small** org costs about the same as on the large org.

## 3. Predictions (large org, warm, p95 of client-observed wall time; tier M)

Derivation of the without-index numbers (assumptions, not measurements): `results` at tier M has about 5.1M rows of
roughly 100–130 bytes each, so about 0.5–0.7 GB of heap. `shared_buffers` stays at the image default (128 MB), so a
sequential scan reads through the kernel page cache of the Docker VM. I assume roughly 4–15M rows per second per core
for a scan with two cheap filters and 2–3 processes in a parallel scan (`max_parallel_workers_per_gather` default 2).
That gives about 0.3–1.0 s for one scan, plus about 50–100 ms of fixed work (the transaction, the join, the aggregate).

Derivation of the with-index numbers: Q4 reads the run's 5,000 `run_attempts` rows through
`run_attempts_run_status_idx`, then does about 5,000 index probes into `results (org_id, attempt_id)` (5 rows each,
filtered by `check_name`) and about 5,000 probes into `cases` by primary key, then a hash aggregate over about 5,000 rows.
At 5–15 µs per warm probe that is about 50–150 ms, plus fixed work. Q5 is two such aggregates plus a full outer join.

| Query                      | Budget | WITHOUT index (prediction)       | WITH `(org_id, attempt_id)` (prediction) |
| -------------------------- | ------ | -------------------------------- | ---------------------------------------- |
| Q4 per-case scores         | 300 ms | **MISS**, p95 400–1,200 ms       | **PASS**, p95 30–150 ms                  |
| Q4t tag-filtered           | 300 ms | **MISS**, p95 400–1,200 ms       | **PASS**, p95 30–150 ms                  |
| Q5 paired inputs           | 300 ms | **MISS**, p95 800–2,400 ms       | **PASS**, p95 60–300 ms (tightest)       |
| Q14 hard-gate scan         | none   | 400–1,200 ms                     | 5–40 ms                                  |
| `results.listByAttempt`    | none   | 400–1,200 ms                     | 1–5 ms                                   |
| Q1 run list (50)           | 100 ms | PASS, p95 3–15 ms (unchanged)    | unchanged                                |
| Q2 reusable baseline       | 50 ms  | PASS, p95 1–8 ms (unchanged)     | unchanged                                |
| Q3 progress / Q7 errored   | none   | 5–40 ms (reported)               | unchanged                                |
| Small-org Q4 (reported)    | none   | 400–1,200 ms (same Seq Scan)     | 1–10 ms                                  |

Expected plan shapes (asserted automatically from `EXPLAIN (FORMAT JSON)`):

- Without the index: a Seq Scan or Parallel Seq Scan on `results` appears in Q4, Q4t, Q5, Q14.
- With the index: no Seq Scan on `results` or `run_attempts` for the large org in any of these; `results_attempt_idx`
  appears as an Index Scan / Index Only Scan / Bitmap Index Scan; Q1 uses `runs_list_idx`; Q2 uses `runs_baseline_idx`.
- Estimated rows within 10× of actual rows on each scan and join node (§9.3 falsifier). I expect the `check_name`/`status`
  filters on `results` and the tag containment on `cases` to be the likeliest violators.

Competing alternative, **timed**, not only explained: Q4 with `AND results.scorer_kind = 'check'` added. That predicate
lets the planner use the existing partial unique index with all three key columns, so I predict it also passes
(p95 30–150 ms) at no extra storage. I expect it to be the cheaper fix for Q4/Q4t/Q5, and to leave Q14 and
`listByAttempt` unfixed because they do not carry a `check_name`/`scorer_kind` predicate, and the §5 FK-index policy unmet.
It would also be a change to the repository's query, and a future M4 `scorer_kind` ('rubric') would make the predicate
change meaning. That trade-off is judged in the ADR from the measured numbers.

### Falsifiers (any one of these means my model is wrong, and I say so in the ADR)

- F1: Q4 without the index has p95 ≤ 300 ms (a Seq Scan of this table is faster than predicted, or the planner finds
  another path).
- F2: Q4 with the index has p95 > 300 ms (the index does not fix the miss; the problem is elsewhere, for example the join
  order or the hash aggregate).
- F3: the small-org Q4 without the index is much faster than the large-org Q4 (the planner is not scanning the whole
  table; my mechanism is wrong).
- F4: Q5 with the index > 300 ms while Q4 with the index passes (the two-aggregate join is the cost, not the scan).
- F5: Q1 or Q2 is not an index scan, or exceeds its budget, at 20,200 runs in the project.
- F6: any plan assertion above fails.

## 4. Decision rule for the index (fixed now)

- **Reason A (fixes a budget miss):** add `results_attempt_idx (org_id, attempt_id)` if it fixes any budget miss, that
  is, a budgeted query misses without it in the no-index diagnostic and passes with it in the final run (≥ 500 samples).
- **Reason B (policy):** if no budget is missed without the index, decide on the §5 FK-index policy ("an FK on a table
  expected to exceed ~1M rows always has an index with the FK columns right after `org_id`"). The default is to add the
  index because the policy says so; I report the write-cost trade-off (insert rows/s, WAL bytes, index size, FK-path
  delete time) so the decision can be overruled.
- ADR 0013 states which reason applied. If both hold, it says so.
- Sample counts: the no-index diagnostic uses 100 samples (warm-up 10). If a diagnostic p95 lands within 20% of its
  budget, that query is extended to 500 before the rule is applied. **Budget verdicts come only from the final run with
  ≥ 500 samples** (warm-up ≥ 50), with the index if added, otherwise without.
- If the index fixes Q4 and Q4t but Q5 still misses, the verdict for Q5 is MISS: I stop and propose fixes (covering index,
  E2 denormalisation) and implement nothing without approval.
- The timed `scorer_kind = 'check'` variant is compared with the index in the ADR. Choosing it over the index would need
  a repository change, which is **not** done under the delegated index decision; if it turned out to be the better fix, I
  would present it as a proposal.

## 5. Decision rule for the planned-attempts cap (fixed now)

Keep `MAX_PLANNED_ATTEMPTS = 100_000` if, for the **worst** of at least 5 runs in **each** of two shapes
(A: 1,000 cases × 100 repeats; B: 20,000 cases × 5 repeats), all three hold:

1. createRun wall time < 10 s;
2. Node RSS growth < 500 MB (RSS sampled every 5 ms after a `gc()`; `resourceUsage().maxRSS` also reported);
3. **no read interference:** a probe loop that issues Q2 on the same 4-connection pool while createRun runs has p95 ≤ 50 ms.
   The same probe's Q2 p95 **without** a concurrent createRun is recorded as the baseline.

If any fails, I propose a lower cap and wait for approval. Predictions: wall time 2–8 s (about 100,000 rows in 19 chunks
of 5,461 rows, each bound as 32,766 parameters, plus UUIDv7 generation and index maintenance on three indexes); RSS growth
100–300 MB; probe p95 close to its baseline. These are guesses; shape B also resolves 20,000 cases first, which I expect to
add 1–3 s.

## 6. Plan assertions and trust checks (what makes the harness believable)

- `runAudit()` (the code behind `db:audit`) must return zero violations after seeding and after the createRun runs; any
  violation aborts the run before measuring.
- The seeder is deterministic: two S seeds in one container give identical fingerprints.
- Sabotage in a copy outside the repository: dropping `results_attempt_idx` after seeding must change the plan (a Seq
  Scan on `results` appears) and the latency, and the bench must fail a plan assertion and exit non-zero. Dropping
  `runs_baseline_idx` must change Q2's plan.
- All timing goes through the real `createDatabase().withTenant`. The bench-local replica of `withTenant` is used only to
  capture SQL for EXPLAIN, never to time.

## 7. Known weaknesses of the setup (stated in advance)

- Q1/Q2 are validated at 20,200 runs in the large org's project (200 large runs plus 20,000 one-case runs). That is the
  realistic run count for roughly a year at the sizing reference in §9.1, not an unbounded one.
- The tiny-run supplement adds 20,000 attempts and 20,000 results to tier M, so the M totals are 5,000,000 base
  results + 90,000 small-org results + 20,000 supplement results = 5,110,000, and 1,000,000 + 30,000 + 20,000 =
  1,050,000 attempts.
- Cold runs restart the container, which empties `shared_buffers` and the plan cache but not the Docker VM's page cache;
  cold numbers are therefore a lower bound on true cold latency. Budgets are judged on warm.
- A 128 MB `shared_buffers` against a working set of about 2 GB means warm numbers partly measure the kernel page cache.
  That is the documented laptop configuration (§9.2), not a server configuration.
- A single machine and one seed: the spread I report is run-to-run noise on this machine, not a confidence interval for
  other hardware.

## 8. Spec experiments NOT performed in M1b-2b (stay OPEN; nothing is ticked)

| Experiment                                      | Status | Reason                                                            |
| ----------------------------------------------- | ------ | ----------------------------------------------------------------- |
| E1 drop each secondary index in turn            | OPEN   | Out of scope for this session's approved plan                     |
| E3 Q6 `DISTINCT ON` vs an `is_current` flag     | OPEN   | Out of scope; Q6 is reported, not budgeted                        |
| E5 parent-delete check cost (unindexed FKs)     | OPEN   | Out of scope (only the `results` FK path is timed, as part of E4) |
| E6 RLS overhead (owner role vs app role)        | OPEN   | Out of scope                                                      |
| E2 Q4/Q5 denormalisation (D15)                  | only if Q4/Q5 miss with the index | Triggered by a budget miss; otherwise not run |
| E7 GIN index on `tags`                          | only if Q4t misses with the index | Triggered by a budget miss; otherwise not run |
| E4 write amplification                          | PARTIAL | Only `results` with and without the new index; `run_attempts` and the rest remain OPEN |
