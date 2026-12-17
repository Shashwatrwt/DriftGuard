# ADR 0014: paired statistics engine (`packages/stats`), and what S1 has and has not established

Status: **proposed. The engine and its harness are built and tested; the production method per input class is NOT yet
selected**, because the pre-registered full simulation has not been run (the owner is asked first, see "Runtime"). Until
it runs, `CLASS_CONFIG` is the provisional `{ method: 'b1', nMin: 20, m: 0 }` for both classes, which the selection
procedure can only raise. Spec: `docs/STATS_SPEC.md`. Pre-registration: `docs/results/stats-hypotheses.md` (criteria
C1–C10, predictions P1–P13, harness checks V1–V7; criteria unchanged since approval, one reference correction). Raw
output and every number below: `docs/results/stats-*.txt` and `stats-sim-smoke*.{jsonl,txt}`.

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
- **Runtime projection** (`stats-sim-timing.txt`, one worker, timing pilot only): about 8 h of wall time on 4 workers for the
  pre-registered S, about 6.5 h with the pre-registered fallback. That falsifies prediction P13 (0.5–6 h) and exceeds the 3 h
  trigger, so the full run is **not started**; the owner decides how to proceed.

**Not established yet:** which method is valid and most powerful per class, `N_MIN`, `m`, whether `B = 4,000` suffices,
whether Holm over BCa p-values is usable, the guidance accuracy (C5/C5b), pairing's value (C6), the multiplicity criterion
(C9), the shared-baseline clustering (P10) and the performance budget (C8). The product risk in charter §2 (binary scores at
pilot size are mostly `inconclusive`) is a prediction (P4, P5), not a result.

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

The full simulation has run (this ADR then records the selection, `N_MIN`, `m`, the D4/D5/D6 outcomes and every criterion
that failed), when a real pilot suite gives real σ̂ values (OQ13), or when M5 decides how coverage and errored attempts
affect a verdict.
