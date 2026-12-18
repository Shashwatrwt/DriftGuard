# ADR 0014: paired statistics engine (`packages/stats`), and what S1 has and has not established

Status: **proposed. The full simulation has run and been analysed (2026-12-18). The selection it yields is reported
below but is NOT adopted; adoption is the owner's decision.** The pre-registered stop condition of prediction P1 fired
(one comparison of the attempts-as-independent comparator, 0.044 from its derived value, limit 0.03). **It was lifted on
2026-12-19** by the pre-registered confirmation run (`OUTCOME: LIFTED`; P1 stays "falsified as written"), so the stop no
longer blocks adoption. What remains open is listed under "P1 confirmation and open owner decisions" below, including the
two readings of the "marginal cell" rule, which give different answers for Class A. `CLASS_CONFIG` in
`packages/stats/src/analyze.ts` is still the provisional `{ method: 'b1', nMin: 20, m: 0 }` for both classes and was not
changed; the spec amendment of §7.6 is not written. Spec: `docs/STATS_SPEC.md`. Pre-registration:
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

524 cells, 4,350,000 replicates, one commit, one code hash; the integrity checks pass. Reported, **not adopted**: the owner
decides (the P1 stop is lifted, see "P1 confirmation and open owner decisions" below):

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

The stop no longer blocks adoption, and nothing else has been decided. Open for the owner:

1. **Strict §7.2 or hypotheses §10 for Class A.** Strict ("every validity cell") gives B1 at N_MIN 30; the §10
   marginal-neighbour reading gives Tango at N_MIN 20. Class B is B1 under both.
2. **Accept or reject the §7.5 product-risk flag.** Class B N_MIN 300 means suites of 30–299 cases are never gated; the
   blocker at N = 100 is the 80%-deterministic stress shape (zv80), and no `m` removes it.
3. **C8 (performance) was not assessed.**
4. **C9 fails as aggregated** (BCa at n = 30, K = 5); the selected method B1 passes all 24 cells.
5. **The binary n = 5,000, r = 5 cell was not re-tested.** Class B's C3 coverage there is exactly 0.8750, at the threshold.
   A separate pre-registration is a candidate.
6. **Follow-ups once decided:** `CLASS_CONFIG` in `packages/stats/src/analyze.ts` (code) and the spec §7.6 amendment
   (spec). Neither is done.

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

The owner decides the open items above, in particular the strict-versus-§10 reading and the §7.5 flag (then `CLASS_CONFIG`
and the spec §7.6 amendment follow, and this ADR becomes accepted), when C8 has been measured, when a real pilot suite gives real σ̂ values
(OQ13), or when M5 decides how coverage and errored attempts affect a verdict.
