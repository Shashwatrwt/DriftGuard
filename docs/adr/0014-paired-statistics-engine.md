# ADR 0014: paired statistics engine (`packages/stats`), and what S1 has and has not established

Status: **accepted, 2026-12-19.** The full simulation ran and was analysed (2026-12-18); on 2026-12-19 the owner adopted
the configuration its pre-registered selection rules yield: **Class A (binary, one repeat): B1, `N_MIN` 30, `m` 0; Class B
(everything else): B1, `N_MIN` 300, `m` 0** (decisions, rejected alternatives and limits in "Decision" below; spec §7.6).
The pre-registered stop condition of prediction P1 had fired (one comparison of the attempts-as-independent comparator,
0.044 from its derived value, limit 0.03) and was lifted on 2026-12-19 by the pre-registered confirmation run
(`OUTCOME: LIFTED`; P1 stays "falsified as written"). `CLASS_CONFIG` in `packages/stats/src/analyze.ts` now holds the
adopted values. **Read "Evidence and the shipped engine" before relying on any recorded number:** the evidence was
produced by the engine at commit 50615a2 (7fde9bf on public history), and 20 of its 524 cells describe the verdict logic at a different `N_MIN` than
the shipped one. Spec: `docs/STATS_SPEC.md`. Pre-registration:
`docs/results/stats-hypotheses.md` (criteria C1–C10, predictions P1–P13, harness checks V1–V7; criteria unchanged since
approval, one reference correction). Results: `docs/results/stats-results.md` (section 10 is the 2026-12-19 update);
confirmation run: `docs/results/stats-p1-confirmation.md` (result in its section 6); deviations and judgement calls:
`docs/results/stats-run-plan.md` §8. Raw output and every number below: `docs/results/stats-*.{txt,jsonl,md}`.

## Context

DriftGuard's core claim is a paired, noise-aware gate with three outcomes (pass, fail, inconclusive), not a threshold on a
mean. M1 delivered the read model (Q5: one row per case with `{mean, nRepeats}` per side, ADR 0011). S1 pulls the
statistical part of M5 forward as a pure package so that the method is chosen by a pre-registered simulation rather than
by taste, before any API or runner depends on it.

## Decisions

1. **Unit of analysis: the case; repeats are nested, not independent.** `d_i` = candidate mean − baseline mean per paired
   case; non-inferiority with an absolute margin δ (required per metric, no default; 0.05 recommended) at α = 0.05 per
   side (a 90% interval): `pass` iff `lo > −δ`, `fail` iff `hi < −δ`, otherwise `inconclusive`. _Rejected:_ treating all
   attempts as independent (the interval is too narrow by √r; the harness shows how often that wrongly passes).
2. **The bootstrap seed hashes case ids and repeat counts, never scores** (SHA-256 of canonical JSON of engine version,
   method, B and the cases sorted by id as `[id, min(rb, rc), max(rb, rc)]`). Postgres `avg(double precision)` can differ in
   the last bit with the summation order; a score-derived seed could then flip a borderline verdict on a CI rerun. The
   sorted pair makes the seed swap-invariant (swapping sides mirrors the interval). _Rejected:_ seeding from the means.
3. **Three candidate interval methods behind one input contract**: paired t (B1), BCa bootstrap (M1; mid-rank `z0`,
   jackknife acceleration, type-7 quantiles, B = 4,000), and, for binary one-repeat input only (Class A), the Tango score
   interval (M2a). Sign-flip (M2b) is kept as a candidate predicted to lose (it is exact only for symmetric differences at
   Δ = 0). Simulation-only comparators are deliberately wrong or weak: B0 (naive threshold), B-PR (attempts as
   independent), B-PR2, B2 (unpaired), percentile bootstrap. _Rejected:_ bootstrap-t (zero SE on all-zero resamples).
4. **Multiplicity is asymmetric.** Overall `pass` needs every item to pass, each at α (intersection–union, no adjustment,
   Berger 1982 as supplied by the owner); the fail side uses Holm, with a documented Bonferroni fallback when a BCa p-value
   is unusable or `α/K < 5/B`. _Rejected:_ Holm on both sides (costs power for nothing on the pass side).
5. **Every guard can only produce `inconclusive`** (fewer than `N_MIN` pairs, all differences equal within 1e-9, an
   unusable BCa interval, fewer than `m` non-zero differences), so a guard can never raise an error rate; it only costs power.
   Validated range 20–5,000 cases; 5,001–100,000 runs the same method flagged `validated: false`; above 100,000 is rejected.
6. **A pure package with enforced determinism.** `src` may not import I/O modules or use `Math.random`, `Date`, `process`
   or `performance` (an ESLint rule, with a sabotage proof). The distribution functions (normal and t quantiles, regularised
   incomplete beta) are written here and checked against SciPy to 1e-11…1e-13 instead of adding a statistics dependency
   (no new dependency; the lockfile only gains the workspace importer). _Rejected:_ `jstat` / `simple-statistics`.
7. **The simulation runs outside CI, with a deterministic smoke tier inside it.** Output is a deterministic function of
   code, Node version and master seed (SHA-256 identical for 1 and 4 worker threads); replicates use replicate-unique case
   ids so the production seed derivation is exercised unchanged and resamples are not shared across replicates.

## What was measured, and what it does not show

All figures are from commands recorded in `docs/results/`; none is a claim about real data.

- **Oracle comparisons** (`stats-oracle.txt`, SciPy 1.18.1 / NumPy 2.5.5, Python 3.14.4): normal, t, gamma, erfc and
  incomplete-beta functions to 1e-11…1e-13; the t interval equals `ttest_1samp`; BCa agrees with a second NumPy
  implementation at B = 2·10⁶ and with `scipy.stats.bootstrap` within 0.03–0.05 SE; Tango agrees with a numerical restricted
  MLE (scores to 2e-6, limits to 5e-6); `casesNeeded` equals the SciPy iteration exactly. xoshiro128\*\* equals the output of
  the reference C `next()` compiled with gcc (`stats-verify.txt`). **Not verified:** the Tango paper's worked example (no
  access to the source); the formulas were derived from the likelihood.
- **Sabotage** (`stats-sabotage.txt`): each of five injected defects (B-PR instead of B1, guard removed, case sort removed,
  strict `<` instead of mid-ranks for `z0`, `Math.random` in `src`) is caught by a named test or by lint, while the unmodified
  copy passes everything. The strict-`z0` defect was first caught only by the tie and oracle tests, not by the swap-mirror
  test; a tie-heavy mirror test was added so the mirror invariant covers it too.
- **Smoke tier** (S = 200 per cell; it validates nothing, MCSE 0.015–0.035): B-PR's margin false-pass was 0.235 (r = 5) and
  0.165 (r = 3) against the derived 0.231 and 0.171, and its coverage was 0.465 and 0.700 against the derived 0.538 and
  0.658 (the r = 5 coverage is 2.1 MCSE low at S = 200; the full run decides whether that is noise, and P1 is falsified if
  it is more than 0.03 off at n ≥ 300); B0's false-pass was 0.47–0.51; B-PR equalled B1 bit for bit at r = 1 in all 200
  replicates; no seed collisions. `stats-sim-smoke-report.txt` has every per-method rate.
- **Runtime** (`stats-sim-timing.txt`, `stats-sim-run-stage{1,2}.txt`): the timing pilot projected 8.92 h at the
  pre-registered S, so the declared two-stage run with the pre-registered fallback was projected at 7.26 h. It took
  **4.07 h** (Stage 1 10,127 s, Stage 2 4,530 s): the projection was 1.78 times too high. P13 is falsified.

## Outcome of the full run (2026-12-18; `stats-results.md`)

524 cells, 4,350,000 replicates, one commit, one code hash; the integrity checks pass. What the rules selected, as reported
on 2026-12-18 (adopted on 2026-12-19, see "Decision" below; the P1 stop was lifted, see "P1 confirmation and open owner
decisions"):

| Rule       | Result                                                                                                                                                                                                                                                  |
| ---------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1 method  | Class A (binary, r = 1): **B1** under the strict rule (spec §7.2); **Tango** under the hypotheses-§10 marginal-neighbour reading. Class B: **B1** under both                                                                                            |
| D2 `N_MIN` | A: 30 strict (20 under §10). **B: 300**, which triggers the §7.5 product-risk flag (N_MIN > 200): suites of 30–299 cases can never be gated. The blocker at N = 100 is the 80%-deterministic stress shape (zv80), P(pass) at Δ = −δ 0.085 against 0.075 |
| D3 `m`     | 0 in both classes; no m removes the zv80 violation                                                                                                                                                                                                      |
| D4         | fires for binary scores: A/A P(pass) at δ = 0.05, n = 100, r = 3 is 0.41 (beta 0.93); smallest tabulated δ reaching 0.50 is 0.10. With Class B `N_MIN` = 300, n = 100 is not gated at all                                                               |
| D5         | not triggered (C10: max difference 0.005); `B` stays 4,000; BCa is not selected                                                                                                                                                                         |
| D6         | not triggered (BCa fallback ≤ 0.3% at n ≥ 100); B1 selected, so closed-form p-values with Holm                                                                                                                                                          |

Criteria: C1–C3 hold for B1 at its (N, m) in both classes, with marginal headroom in places (Class B coverage 0.8750 exactly at the
0.875 threshold in the n = 5,000, r = 5 cell, where BCa is disqualified at 0.8740). C4, C5, C5b (minimum 0.7502, marginal), C6,
C10 pass; C7 passes (smoke digests identical for 1 and 4 workers; 27 strided full-run cells byte-identical on 1 worker); C8 not assessed; **C9 fails as aggregated** (BCa at n = 30, K = 5; B1 passes
all 24 cells). Harness checks V1b and V5 each fail in one power-curve cell that no criterion reads. Falsified predictions: **P1**
(as written), **P13**, and the `N_MIN` clause of **P3** (predicted 30 or 100, observed 300). P4 and P5 (A/A pass rates) held.

**Not established:** the performance budget (C8, machine state unconfirmed); cross-stage seed distinctness (V3 is per stage);
anything about real suites (OQ13). The product risk of charter §2 is now a measured finding for the simulated mechanisms: binary
scores at r = 1 have A/A P(pass) 0.21 at n = 100 and 0.42 at n = 300, and Class B suites below 300 cases are ungateable under the
rule as written.

## P1 confirmation and open owner decisions (2026-12-19)

The confirmation run pre-registered in `docs/results/stats-p1-confirmation.md` reran the two beta n = 5,000, r ∈ {5, 3}
cells on a fresh data stream at S = 7,000 (same code, `codeSha256` `3bffc70d…7b79`; 14,000 seeds, 0 collisions). Result:
**LIFTED.** The focal B-PR coverage was 0.5294 ± 0.0060 against 0.494 ± 0.0158 in the full run (derived value 0.538), about
2.1 combined standard errors apart (hand arithmetic), so the original is read as a low draw; all four B-PR comparisons are
within 0.03, and B1 coverage is 0.8966 ± 0.0036 (r = 5) and 0.9043 ± 0.0035 (r = 3), above the 0.875 threshold. The two
values are not pooled. P1 stays "falsified as written". This supports the derivation, the B-PR code and the beta generator
on these two cells; it does not prove them.

The stop no longer blocks adoption. The questions open at that point (settled on 2026-12-19 in "Decision" below, except
where marked):

1. **Strict §7.2 or hypotheses §10 for Class A.** Strict ("every validity cell") gives B1 at N_MIN 30; the §10
   marginal-neighbour reading gives Tango at N_MIN 20. Class B is B1 under both.
2. **Accept or reject the §7.5 product-risk flag.** Class B N_MIN 300 means suites of 30–299 cases are never gated; the
   blocker at N = 100 is the 80%-deterministic stress shape (zv80), and no `m` removes it.
3. **C8 (performance) was not assessed.**
4. **C9 fails as aggregated** (BCa at n = 30, K = 5); the selected method B1 passes all 24 cells.
5. **The binary n = 5,000, r = 5 cell was not re-tested.** Class B's C3 coverage there is exactly 0.8750, at the threshold.
   A separate pre-registration is a candidate.
6. **Follow-ups once decided:** `CLASS_CONFIG` in `packages/stats/src/analyze.ts` (code) and the spec §7.6 amendment
   (spec). Both are done (2026-12-19).

## Decision (2026-12-19)

Adopted by the owner, each as the result of applying a pre-registered rule, not as a tuning choice:

1. **Class A uses the strict reading of spec §7.2** (valid iff C1–C3 hold in every validity cell with `n ≥ N`), so the
   selected method is **B1 for both classes**: Class A (binary, one repeat) `N_MIN` 30, Class B (everything else)
   `N_MIN` 300, `m` 0 in both. Written into `CLASS_CONFIG` and spec §7.6.
2. **The §7.5 product-risk flag is accepted.** Class B `N_MIN` 300 is a documented product limit: a suite of fewer paired
   cases gets `inconclusive / insufficient_paired_cases` together with power guidance (cases needed, certifiable δ, MDE),
   never a pass or a fail. Suites of 30–299 cases (Class B) and 20–29 cases (Class A) are not gated.
3. **Two follow-up experiments**, each to be pre-registered separately and **not done now**: (a) the binary `n = 5,000`,
   `r = 5` cell (see limitations); (b) a data-driven guard in place of the size-only `N_MIN`. A third follow-up came out of
   the integrity check below: (c) G5 (shared baseline, P10) at `n ≥ 300` under the shipped configuration.

**Rejected alternatives.**

- **BCa.** Class A: pilot power 0.2011 against B1's 0.2508 at its smallest valid pair (loses by 0.0497, tie margin 0.0064).
  Class B, strict: no valid pair, because of one marginal violation (coverage 0.8740 against the 0.875 threshold in
  `G1G2:base:binary:n5000:r5:dm1`); even under the §10 reading it ties B1 (0.3102 against 0.3103, tie margin 0.0011), and
  the tie goes to B1 by the simplicity order (closed form, no random numbers). BCa also fails C9 as aggregated (n = 30,
  K = 5), where B1 passes all 24 cells.
- **Tango (Class A).** It is valid down to `N = 20` (0 violations in 84 cells), which B1 is not, and it wins Class A only under
  the hypotheses-§10 reading (power 0.2508 against B1's 0.2358 at its lenient pair (20, 10)). Under the strict reading the
  two tie (difference 0.00003, tie margin 0.0068) and the order B1 > BCa > Tango decides. Cost of this choice: Class A
  suites of 20–29 cases are not gated although Tango could have gated them.
- **The hypotheses-§10 reading** (a marginal violation, within 2 MCSE, does not disqualify unless a neighbouring cell of the
  same shape also fails). It was not the rule implemented before the run, and it changes the Class A winner, so choosing it
  after seeing the results would be a post hoc choice.
- **A smaller Class B `N_MIN` (20, 30 or 100).** B1 violates C1/C3 at `N = 20` in 15 cells (34 violations), at `N = 30` in
  8 cells (18), at `N = 100` in 2 cells (4; both `zv80` at Δ = −δ: P(pass) 0.0846 binary, 0.0856 beta, against 0.075 with an MCSE of
  0.0028, 3.4 MCSE, not marginal). No `m` helps (`m` = 5, 10, 20 leave 4, 2, 2 violations at `N = 100`). Spec §7.5: the
  finding is reported, not tuned away, and the criteria are not relaxed.

**Limitations.**

- **C8 (performance) was not assessed** (`sim/perf.ts` not run; machine state unconfirmed). The spec §14 budget is a proposal.
- **The binary `n = 5,000`, `r = 5` cell was not re-tested.** Class B's C3 coverage for B1 there is exactly 0.8750, at the
  threshold, and the Class B validity rests on it (BCa has 0.8740 in the same cell). The confirmation run covered the beta
  cells only. Follow-up (a).
- **`N_MIN` is blunt.** It gates by suite size, not by whether the suite is mostly deterministic, and the figure 300 is set by one
  stress shape of the grid (`zv80`), not by a measured property of real suites (OQ13). Follow-up (b).
- Everything in "Consequences and known limits" below still applies (simulated mechanisms only; clustered cases, ordinal
  scales and informative missingness not simulated).

## Evidence and the shipped engine

**What the evidence describes.** Every simulation number in this ADR and in `stats-results.md` was produced by the engine at
commit **50615a2** (7fde9bf on public history), `codeSha256` **3bffc70d…7b79** (a hash of the non-test sources of `packages/stats/src`,
`packages/stats/sim` and `packages/core/src`). **The only change to those sources since then is `CLASS_CONFIG`** (values and
its doc comment); the two test files that changed are excluded from the hash. The diff, taken against the working tree
because the change is not yet committed (`git diff 50615a2 HEAD -- packages/stats/src`, or with 7fde9bf, is empty until it is):

```
$ git diff 7fde9bf -- packages/stats/src packages/stats/sim packages/core/src ':(exclude)*.test.ts'   # 7fde9bf = 50615a2 on public history
diff --git a/packages/stats/src/analyze.ts b/packages/stats/src/analyze.ts
--- a/packages/stats/src/analyze.ts
+++ b/packages/stats/src/analyze.ts
@@ -32,13 +32,13 @@ export interface ClassConfig {
 }

 /**
- * Production configuration per input class. **Provisional until the pre-registered simulation has run**
- * (docs/results/stats-hypotheses.md; spec §7): B1 is the tie-break default, `nMin` 20 and `m` 0 are the
- * floors the selection procedure can only raise. The final values are written here by a dated amendment.
+ * Production configuration per input class, as selected by the pre-registered simulation and adopted by the owner on
+ * 2026-12-19 (spec §7.6, ADR 0014). Class A (binary, one repeat): B1, N_MIN 30. Class B (everything else): B1, N_MIN 300,
+ * a documented product limit (suites below it are `inconclusive` with power guidance). `m` is 0: no m helped.
  */
 export const CLASS_CONFIG: Readonly<Record<InputClass, ClassConfig>> = {
-  A: { method: 'b1', nMin: 20, m: 0 },
-  B: { method: 'b1', nMin: 20, m: 0 },
+  A: { method: 'b1', nMin: 30, m: 0 },
+  B: { method: 'b1', nMin: 300, m: 0 },
 };

 export interface AnalyzeOptions {
```

(The `index` line of the diff header is omitted. Code at this state has a different `codeSha256`; the sample below shows
`235ec61b…4753`.)

**Note on commit hashes.** Commits 50615a2 and 8790e41 predate a history rewrite that removed co-author trailers; their
current hashes on `main` are 7fde9bf and f2e2c8e, with identical trees. The result files recorded the old hashes and were
not edited. Content hashes (`codeSha256`, the driver SHA-256) are unchanged and are the durable identity.

**Integrity finding: not every recorded cell is independent of `CLASS_CONFIG`.** The harness calls the public `analyze`, which
applies `N_MIN` and `m` from `CLASS_CONFIG`. Most cells store the **unguarded** verdict and the non-zero count, and the
analysis applies every `(N, m)` afterwards (spec §7), so they do not depend on it: G1–G4, G7, G8 and the V4 check, and
therefore the selection D1–D6 and the evaluation of C1–C3. The cells that count the **guarded** outcome (`sim/cell.ts`, G5 and
G6) do: **G5 (4 cells, n = 100, r = 3) and the 16 G6 cells with n = 30 or 100 are Class B below the shipped `N_MIN` 300, so 20
of the 524 recorded cells describe the verdict logic at `N_MIN` 20, not the shipped engine.** (The 8 G6 cells at n = 300 are not
affected: `n ≥ N_MIN`.) Consequences:

- P10 (shared baseline, G5, n = 100) is a statement about the interval rule only: the shipped engine returns no pass and no
  fail at n = 100 (Class B). Follow-up (c) would measure it where the engine does gate.
- C9 (multiplicity) for B1 at n = 30 and 100 was measured at `N_MIN` 20. The shipped engine maps those items to
  `inconclusive`; guards only ever map to `inconclusive` (decision 5), so its error rates there can only be lower. At n = 300
  the measurement stands.
- The smoke digest `9d14b37c…6d1a` (4 standard cells, whose only read of the guarded outcome is a permutation-equality check)
  and the oracle fixtures do not depend on `CLASS_CONFIG`. After the change `pnpm --filter @driftguard/stats test` passes (148
  tests), including both; had either moved the work would have stopped.

**Sample verification (a sample, not a full re-run).** The statements above rest on reading the code, so a sample was run at the
changed code and compared with the stored Stage 1 lines. 27 of Stage 1's 448 cells (every 17th, offset 4), chosen to include
G1G2 (9 cells), G3 (13), G4 (2), G8 (1), one G5 cell and one G6 cell at n = 30:

```
systemd-run --user --scope -q -p MemoryMax=2G -p MemorySwapMax=0 pnpm --filter @driftguard/stats exec node --import tsx sim/run.ts --tier full --stage 1 --stride 17 --offset 4 --workers 4 --out <scratch>/closeout-sample.jsonl --log <scratch>/closeout-sample-run.txt --verify-against docs/results/stats-sim-raw-stage1.jsonl
node docs/results/stats-closeout-sample-compare.mjs <scratch>/closeout-sample.jsonl docs/results/stats-sim-raw-stage1.jsonl
```

Result (`stats-closeout-sample-run.txt`, `stats-closeout-sample-compare.txt`, cells in `stats-closeout-sample.jsonl`; 711 s
wall, 242,000 seeds, 0 collisions): `verify-against: 25 identical, 2 different`, and per cell **all 25 non-G5/G6 cells (G1G2 9,
G3 13, G4 2, G8 1) are byte-identical to the stored lines, and the G5 and G6 cells differ.** The difference is the one predicted: in
`G5:base:binary:n100:r3:d0` B1's pass count over 2,000 baselines × 20 candidates was 16,272 and is now 0 (BCa 16,539 → 0), and
every counter of `G6:K5:rho0:n30:one-margin` is 0. The sample therefore supports the static reading for the cells it covers.
**What it does not cover:** 421 of the 448 Stage 1 cells and all Stage 2 cells were not re-run (3 of the 4 G5 cells and 23 of
the 24 G6 cells are by reading only, including the unaffected G6 n = 300 cells), and the sample cells ran with the sample's own
`codeSha256`, so they are a check of the claim, not a replacement of the recorded evidence.

## Consequences and known limits

- Only the simulated mechanisms are validated (binary and beta scores; heterogeneity, ceiling, zero-variance, sparse
  regression, correlation, completely-random missingness). Clustered cases, ordinal judge scales and informative missingness
  are not simulated; the spec's §15 lists them, and §15 carries the M5 backlog (including how low paired-case coverage
  should affect a verdict).
- Deviations from the pre-registration found during the build, all disclosed in the relevant file: the raw output is
  per-cell JSONL aggregates instead of per-replicate CSV; the V1 cross-language check is to the 3 printed decimals (5e-4),
  not 1e-6; V2 is met as "verdicts of B1, BCa, Tango and `combine` come from the public API; `sim/internal-runs.ts` alone uses
  an internal seed or B override (V4, G8)"; the BCa Bonferroni/Holm instability test considers only `fail`-candidate items.
- Numerics are per Node major version (V8's `Math.log`/`exp` can differ); determinism is guaranteed per engine version.

## Revisit when

Any of the three follow-up experiments (a), (b), (c) is pre-registered and run; C8 has been measured; a real pilot suite gives
real σ̂ values (OQ13); or M5 decides how coverage and errored attempts affect a verdict. Any change to `CLASS_CONFIG` or to the
sources hashed into `codeSha256` after this date needs the evidence statement above re-checked.
