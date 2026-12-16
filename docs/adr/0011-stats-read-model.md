# ADR 0011: The statistics-facing read model

Status: accepted (M1b-2a). Spec: `docs/M1_SPEC.md` §1, §3.3.6, §5 (Q2–Q5, Q7, Q9, Q13), §8.3 "Nesting and
pairing", OQ6 and OQ15.

## Context

Repeats of one case are not independent samples of the agent: they share the case's difficulty. Treating the
5,000 attempts of a 1,000-case run as 5,000 observations (pseudo-replication) makes every confidence interval
too narrow and every regression look significant. The schema nests repeats inside a case; the read model must
make the right unit of analysis the only one available.

## Decision

- **The case is the unit of analysis.** `scores.perCase(runId, check, {tag?})` (Q4, Q4t) returns one row per
  case: `{ caseId, mean, nRepeats }`, the mean of the case's ok scores over its repeats and how many repeats it
  averages. No attempt-level score is reachable from the stats-facing types; a test fixes the exact key set.
- **Q5 pairs on case id** with a `FULL OUTER JOIN` of two Q4 aggregates: `{ items, nPaired, nBaselineOnly,
nCandidateOnly }`, where `null` on a side means that run has no ok score for the case. Because a run pins
  case revisions (ADR 0004), a revised case shows up as one baseline-only item (old id) and one
  candidate-only item (new id): coverage is reported, not hidden by an inner join.
- **Full pairing is `suite_hash` equality** (`runs.checkCompatibility(baseline, candidate)`, RP7): the result
  is `{ sameDataset, sameSuite, engineVersionMatch, baselineEngineVersion, candidateEngineVersion }`. It
  throws `NotFoundError` if either run is missing. The field was called `fullyPaired` in the plan; it is
  `sameSuite` because equal `suite_hash` says the suites are identical, not that every case produced a score.
  A differing `engine_version` is surfaced here for M5 to turn into `inconclusive`; M1 compares nothing.
- **Q2** (`runs.findReusableBaseline`): the most recently _finished_ completed run in the project with the
  same agent version, `suite_hash` and mode and at least `minRepeats` repeats (`finished_at DESC, id DESC`).
  Finish order, not creation order, decides. **Q3** `progress` returns all five statuses (zeros included) and
  `total`. **Q7** `listErrored` omits `output`. **Q9** `listForPr` and **Q13** `historyForCase` order by
  `created_at DESC, id DESC` (a total order: runs created in one transaction share `created_at`) and take a
  bounded `limit` (Q9 default 50, max 200; Q13 default 100, max 500). Q13 is provisional (M6).

## Informative missingness (known limit, by design)

Errored attempts have no ok score, so they are **absent from Q4 and Q5**. This is **informative missingness: a
regression that increases errors is invisible to Q5; Q5 must never be the sole input to a verdict.** Example,
tested: a case whose baseline has 3 ok repeats at 1.0 and whose candidate has 1 ok repeat at 1.0 and 2 errored
repeats reads as an unchanged mean of 1.0 (`nRepeats` 3 versus 1). Q3 and Q7 are where the errors show.
The verdict logic (M5) must read Q3/Q7 alongside Q5 and decide whether errors count as failures, block, or
make the comparison inconclusive. That policy is a new open question, **OQ15 (M5)**, added to the spec next
to OQ6 (M3, which fixes only which rows an agent error writes).

Two precise consequences for M3/M5 authors: Q4 follows `results.status = 'ok'`, not the attempt's status, so
an errored attempt that also carries an `ok` result would be counted; the runner must not write one. And
`nRepeats` is the number of ok results of that check, not the number of repeats planned.

## Rejected alternatives

- **Return attempt-level rows and aggregate in the stats layer.** Makes pseudo-replication one `groupBy` away
  and moves a correctness rule out of the one place that can enforce it.
- **Score an errored attempt as 0 in Q4.** Silently decides OQ6/OQ15, and conflates an infrastructure error
  (not the agent's fault) with an agent failure. Excluding and reporting beside Q3/Q7 keeps the decision visible.
- **Inner join in Q5.** Hides unpaired cases; the verdict needs the coverage numbers.

## Consequences

Q4/Q5 are small (one row per case) and, if they miss their budgets in M1b-2b, the fix is an index decision
(`results (org_id, attempt_id)`), not a change of contract.
