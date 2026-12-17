# S1 statistics engine: pre-registration (written 2026-12-17, before any simulation exists)

Status: **pre-registration.** Nothing here is a result. Every figure is either arithmetic from `docs/results/stats-spec-arithmetic.txt` (script included there, Python standard library only) or a prediction made from assumptions, recorded so the simulation can prove me wrong. **This file is frozen when the first full simulation run starts** (timing pilots and the CI smoke tier are not full runs). After that, corrections go into dated addenda at the end and into ADR 0014, never into the text above them, as in `m1b2b-hypotheses.md`.

Spec: `docs/STATS_SPEC.md` (the procedure in its §7 and the guards in its §11 are fixed by this file and the spec together). Structure follows ADEMP (Morris, White & Crowther 2019; reference status in spec §17).

## 1. Aims

1. Compare candidate methods for the three-outcome non-inferiority gate **by simulation** and select one per input class by the procedure in spec §7, with no choice left to taste.
2. Establish the minimum suite size `N_MIN` and the non-zero-difference guard `m` below which a verdict is always `inconclusive`.
3. Show that the wrong-but-common methods (naive threshold; attempts as independent) are exposed by the harness. If they are not, the harness is wrong.
4. Test the power guidance against simulated truth, the multiplicity rule, the bootstrap's reproducibility and the cost of a shared baseline.

## 2. What the data can decide, and what it cannot

Decidable: method per class, `N_MIN`, `m`, whether `B = 4,000` is enough, whether Holm over BCa p-values is usable. Not decidable: δ (a product choice; only its consequences are tabulated), OQ13 (no real suite exists), OQ14 policy.

## 3. Data-generating mechanisms (D) and grid

All cases are drawn **fresh in every replicate** from the population, so coverage of the population estimand Δ is meaningful. The generator works at **attempt level** and aggregates exactly as Q4 does (mean of the case's ok scores, `nRepeats`), so the engine receives the real Q5 shape and the attempt-level comparators (B-PR2) have data to misuse.

**Base mechanism.** Case difficulty `θ_i ~ N(μ_θ = 1.0, σ_θ² = 1.0)` on the logit scale; baseline success probability `p_b = expit(θ_i)`; candidate `p_c = expit(θ_i + β + ε_i)`, `ε_i ~ N(0, σ_ε² = 0.5²)`. `β` is solved by deterministic quadrature so that `E[p_c] − E[p_b]` equals the target Δ. Scores: **binary** = Bernoulli(p) per attempt; **beta** = Beta(pκ, (1−p)κ) with κ = 6. Realised properties (arithmetic §5): `E[p_b] = 0.697`; σ_d (SD of the per-case difference) at Δ = 0:

| scale  | r = 1                  | r = 3 | r = 5 | corr of case means (r = 1/3/5) |
| ------ | ---------------------- | ----- | ----- | ------------------------------ |
| binary | 0.599 (flip rate 0.358) | 0.354 | 0.280 | 0.15 / 0.34 / 0.45             |
| beta   | 0.242                  | 0.158 | 0.136 | 0.53 / 0.72 / 0.78             |

**Stress scenarios** (G3). Each changes one thing from the base and is calibrated to the same target Δ:

| ID      | Change                                                                                                                                                  |
| ------- | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| ceil    | `μ_θ = 3.5`: `E[p_b] = 0.955` (arithmetic §6; the plan's "0.97" was a target, 0.955 is what the parameter gives)                                          |
| zv50    | 50% of cases are deterministic: `p_b = p_c = 1`, so `d_i = 0` exactly; the rest carry the whole Δ (target Δ divided by the stochastic fraction)           |
| zv80    | the same with 80% deterministic                                                                                                                         |
| sparse  | 10% of cases regress (`p_c = p_b(1 − γ)`), the rest are unchanged (`ε = 0`); γ solved for the target; a cell with γ > 1 is reported infeasible, not run   |
| heavy   | `ε` is a scaled t with 3 degrees of freedom (variance σ_ε²); β calibrated by a fixed-seed Monte Carlo of 2·10⁶ draws, Δ error reported (target ≤ 5·10⁻⁴)  |
| het-lo / het-hi | `σ_θ = 0.5` / `σ_θ = 3.0` (heterogeneous case difficulty)                                                                                      |
| rho-lo / rho-hi | `σ_ε = 1.5` / `σ_ε = 0.1` (weak / strong baseline–candidate correlation); realised correlation reported                                         |
| mcar    | each attempt is dropped completely at random with probability 0.1 per side: unequal `nRepeats`, and cases with every attempt of a side dropped become unpaired |

**Grid** (≈ 520 cells; this is larger than the approved plan's ≈ 320 because the Class A shapes needed their own stress cells):

| Group | Cells                                                                                                                                                                                                                           | Count |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----- |
| G1+G2 | base mechanism: {binary, beta} × n {20, 30, 100, 300, 1000, 5000} × r {1, 3, 5} × Δ/δ {0, −0.5, −1, −1.5, −2, −3}, δ = 0.05 (Δ = 0 and −1 are the validity cells; the others are power curves)                                  | 216   |
| G3    | stress scenarios, n {20, 30, 100, 300}, Δ/δ {0, −1}: r = 3 × {ceil, zv50, zv80, sparse, heavy, het-lo, het-hi, rho-lo, rho-hi, mcar} × {binary, beta} (160); and r = 1 binary (Class A) × the same list without mcar (72)      | 232   |
| G4    | δ sensitivity: δ ∈ {0.02, 0.03, 0.10} × {binary, beta} × n {30, 100, 300} × r = 3 × Δ/δ {0, −1}                                                                                                                                 | 36    |
| G5    | shared baseline (OQ14): one baseline run against **20** independent candidate runs, 2,000 baselines, n = 100, r = 3, {binary, beta} × Δ/δ {0, −1}; informational                                                                | 4     |
| G6    | multiple metrics: K ∈ {2, 5} × metric-difference correlation {0, 0.8} × n {30, 100, 300}, binary, r = 3, two situations (all items at Δ = −δ; one item at −δ and the others at +0.10)                                           | 24    |
| G7    | beyond the validated range: n = 20,000, r = 3, {binary, beta} × Δ/δ {0, −1}; informational, no pass/fail criterion                                                                                                              | 4     |
| G8    | bootstrap size check: B = 20,000 against 4,000 on the same data, n {30, 100}, {binary, beta}, Δ/δ {0, −1}                                                                                                                       | 8     |

Equal `r` on both sides except in mcar. The Class A validity set is binary r = 1 in G1/G2 and G3 (r = 1); every other cell is Class B (spec §2).

## 4. Methods (M) and performance measures (P)

Methods: B0, B1, M1 (BCa, B = 4,000), M2a (Tango, Class A only), M2b (sign-flip), and the simulation-only comparators B-PR, B-PR2, B2, M1-pct (spec §6). All methods see the same replicate data (common random numbers); the raw output stores, per replicate: unguarded verdict, `Δ̂`, `lo`, `hi`, `sd`, `nPaired`, `nNonzero`, `seedHex`, `pFail`.

Estimand: Δ (population of cases). Performance measures, each with its Monte Carlo standard error (MCSE): P(pass), P(fail), P(inconclusive); coverage of Δ and both tail miss rates; mean interval width; bootstrap-noise flip rate (G8, V4); fallback rate (G6).

## 5. Criteria (all evaluated on point estimates; "marginal" = within 2 MCSE of a threshold, reported)

Validity cells = cells with true Δ = 0 or −δ. `N` and `m` are the spec §7 parameters (a guard only turns decisions into `inconclusive`).

| ID   | Criterion                                                                                                                                                                                                                     |
| ---- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| C1   | **Margin validity.** At Δ = −δ, in every validity cell of the class with `n ≥ N`: `P(pass) ≤ 0.075` **and** `P(fail) ≤ 0.075`.                                                                                                 |
| C2   | **A/A.** At Δ = 0 in the same cells: `P(fail) ≤ 0.05`.                                                                                                                                                                         |
| C3   | **Coverage.** In the same cells, over replicates that pass the guard: coverage of Δ ≥ 0.875, upper-miss `P(hi < Δ) ≤ 0.075` and lower-miss `P(lo > Δ) ≤ 0.075`. Unconditional coverage is reported beside it. Methods that produce no interval (M2b) are exempt and therefore not selectable until an interval is specified. |
| C4   | **Wrong baselines are exposed.** At Δ = −δ in Class B cells with `n ≥ 100`, r ∈ {3, 5}, both scales: B0 `P(pass) > 0.40`; B-PR `P(pass) > 0.075` and coverage < 0.75. At r = 1, B-PR output equals B1 **bit for bit** in every replicate. **If B-PR is not exposed, the harness is suspect: stop, no result is used.** |
| C5   | **Guidance formula.** In base-mechanism Class B cells at Δ = 0, `n ∈ {30, 100, 300, 1000}`: B1's simulated `P(pass)` is within ±0.10 of `Φ(δ√n/σ_d − t_{0.95,n−1})` with the **population** σ_d from arithmetic §5.                |
| C5b  | **Conservative guidance.** In base-mechanism cells at Δ = 0, n ∈ {100, 300}, δ = 0.05: in ≥ 75% of replicates `nNeededConservative` ≥ the `nNeeded` computed from the population σ_d. The same fraction for the point version is reported (expected near 50%). |
| C6   | **Pairing earns its keep.** In beta cells with realised correlation ≥ 0.5, n ∈ {100, 300}, Δ = 0: `P(pass)` of B1 exceeds that of B2 by more than `2√2·MCSE`.                                                                   |
| C7   | **Determinism.** (a) Two smoke-tier runs, and runs with 1 and 4 workers, give an identical SHA-256 of the output. (b) Every 20th cell of the full run (by cell id), rerun with a different worker count, is byte-identical.     |
| C8   | **Performance** budget of spec §14 met (measured only after the owner confirms the machine state; a miss is reported as a miss).                                                                                                |
| C9   | **Multiplicity (G6).** With Holm (and with the Bonferroni fallback): `P(any item fails)` when all K items are at Δ = −δ ≤ 0.075; `P(overall pass)` when one item is at −δ and the others at +0.10 ≤ 0.075. The unadjusted any-fail rate is reported and predicted to exceed 0.075 for K = 5. |
| C10  | **Bootstrap size (G8).** The absolute difference between the rate at B = 4,000 and the rate at B = 20,000 is at most 0.01, for P(pass) and for P(fail), in every G8 cell.                                                                                                               |

Thresholds are chosen before any data. `0.075 = 1.5α` is a liberal-robustness convention commonly attributed to Bradley (cf. Bradley 1978, _Br. J. Math. Stat. Psychol._ 31, 144–152; citation confirmed via secondary sources (reference lists), publisher page not checked); **I have not verified Bradley's criterion from the paper**, so the threshold is defined here on its own terms and stands without that attribution. At S = 10,000 it is 11.5 MCSE above the nominal 0.05, at S = 4,000 it is 7.3 and at S = 2,000 it is 5.1 (arithmetic §1), so a cell near the threshold is a real finding, not noise.

## 6. Predictions (P) and falsifiers

Predictions use normal approximations and the mechanism above; they are guesses to be corrected by the ADR.

| #   | Prediction                                                                                                                                                                                                                                                                                                                              | Falsified if                                                                          |
| --- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| P1  | B-PR at the margin, large n: false pass **0.171 (r = 3), 0.231 (r = 5)**; coverage **0.658, 0.538** (arithmetic §2; this follows from its definition, whatever the data).                                                                                                                                                                  | more than 0.03 away at `n ≥ 300` (derivation or implementation wrong: stop).          |
| P2  | B0 at the margin: false pass **≈ 0.50** (0.45–0.55) at `n ≥ 100`.                                                                                                                                                                                                                                                                         | outside that range at `n ≥ 100`.                                                      |
| P3  | B1 and M1 fail C1 or C3 at `n = 20` in at least one skewed shape (zv80, sparse, ceil, heavy); the Class B `N_MIN` ends in {30, 100}, `m` in {0, 5}. Confidence: low.                                                                                                                                                                      | B1 meets C1–C3 in every Class B cell at `n = 20` (then `N_MIN = 20`; accepted).       |
| P4  | **Class A (binary r = 1) is mostly `inconclusive` at pilot size.** B1's A/A `P(pass)`: ≈ 0.21 at n = 100, 0.42 at n = 300, 0.84 at n = 1,000 (from σ_d = 0.599; arithmetic §10); `nNeeded` = 888 (arithmetic §5). This is the charter §2 product risk, expected to be a finding.                                | simulated A/A `P(pass)` at n = 100 is ≥ 0.40 for B1.                                     |
| P5  | **D4 fires for binary scores, not for beta:** A/A `P(pass)` at n = 100, r = 3, δ = 0.05 is ≈ **0.40** binary, ≈ **0.93** beta (arithmetic §5).                                                                                                                                                                                           | simulated binary value ≥ 0.50, or beta value < 0.50.                                  |
| P6  | Sign-flip (M2b) violates C1 in the zero-heavy cells (zv50, zv80, ceil): `P(pass) > 0.075` at the margin, because it gains confidence from many exact zeros.                                                                                                                                                                               | M2b meets C1 in every such cell.                                                      |
| P7  | Tango vs B1 (Class A): no strong prediction. Expect a tie at `n ≥ 300`. At `n ≤ 100` Tango may be less conservative.                                                                                                                                                                                                                      | (none; reported)                                                                      |
| P8  | M1 (BCa) and B1 agree within MCSE at `n ≥ 1,000`; BCa differs from percentile mainly in sparse/heavy/zv cells at `n ≤ 100`.                                                                                                                                                                                                               | BCa and B1 differ by > 3 MCSE at `n = 5,000`.                                         |
| P9  | **Bootstrap-noise flip rate** (two independent seeds, B = 4,000) ≈ **0.8%** at margin cells and ≤ **1.4%** at the worst A/A cell (arithmetic §8, normal-bootstrap approximation). So B = 4,000 is probably enough, and C10 holds.                                                                                                          | flip rate > 3% in any cell with `n ≥ 100`, or C10 fails (then B is raised: D5).       |
| P10 | **Shared baseline (G5):** with two same-size runs, the estimates of different PRs against one baseline have correlation ≈ 0.5, so the count of false passes among 20 PRs at the margin has variance **≈ 4.9×** the binomial (arithmetic §9).                                                                                              | measured ratio < 2.5 or > 8.                                                          |
| P11 | The BCa p-value inversion is stable (fallback rate < 1% of families) for `n ≥ 100`; unstable cases concentrate at `n ≤ 30` with many zeros.                                                                                                                                                                                              | fallback rate ≥ 5% in any G6 cell with `n ≥ 100` (D6).                                |
| P12 | **Which method wins (Class B): B1.** It is the tie-break default and I expect it to qualify at a small `N`. If BCa qualifies at a smaller `N` than B1 or has materially higher pilot power, BCa wins; I do not predict this.                                                                                                                  | (the selection procedure decides; this prediction is scored afterwards)                |
| P13 | Runtime: the full run needs **1–3 h on 4 worker threads** (a guess from a draw-rate assumption of 50–150 M resample draws per second; the BCa cost is `n·B` draws per replicate; n = 5,000 cells dominate).                                                                                                                                 | measured projected time (timing pilot) outside 0.5–6 h.                               |

## 7. Harness validity checks (V): if one fails, the affected results are void

| ID | Check                                                                                                                                                                                                                                                                                                       |
| -- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| V1 | **DGM calibration.** For every base cell the TypeScript quadrature's β, `E[p_b]`, `E[p_c]` and σ_d match `stats-spec-arithmetic.txt` §5 to 1e-6 (a cross-language check). The mean of the replicate `Δ̂` is within 3 MCSE of the target Δ in every non-mcar cell.                                              |
| V2 | **Production path.** The simulation calls only the public `analyze`/`combine` (a test asserts the imports). Case ids are **replicate-unique**: `<cellId>:<replicate>:<i>`. There is no seed override on the public API.                                                                                     |
| V3 | **Seeds are not reused.** Every `seedHex` in the whole run is distinct (checked by sorting the column of the raw output). The birthday bound for distinct inputs is below 1.5e-26 even for 3 million replicates (arithmetic §7), so a repeat means a bug. A fingerprint of the first 16 resample index vectors is also distinct within each cell. |
| V4 | **Production seeds vs independent seeds.** Three cells (binary r = 3 n = 100 Δ = −δ; beta r = 3 n = 100 Δ = 0; binary r = 3 n = 300 Δ = −δ) are run with the production seed and again with an independently salted seed (internal `analyzeWithSeed`, not exported). `P(pass)` and `P(fail)` differ by at most `2√2·MCSE`. The verdict-disagreement rate is reported (P9).      |
| V5 | **No serial dependence.** In every cell the lag-1 autocorrelation of the pass indicator and of the fail indicator is within `4/√S`.                                                                                                                                                                          |
| V6 | **MCSE formula holds.** Split each cell's S replicates into 10 batches; across all cells with a rate between 0.02 and 0.98, the mean ratio of the empirical variance of the batch rates to the binomial variance `q(1−q)/(S/10)` lies in [0.9, 1.1].                                                       |
| V7 | **Identities.** B-PR = B1 bit-for-bit at r = 1; B0's verdict equals `Δ̂ > −δ`; swapping baseline and candidate in a sample of 1,000 replicates per method mirrors the interval (1e-12 for BCa, exact for B1) and the seeds are identical; permuting items is bit-identical.                                 |

**Why replicates stay independent (and the MCSE stays valid).** The data stream of a replicate is seeded from `SHA-256(master, cell, replicate, "data")`. The bootstrap seed is derived by the production rule from the case ids and repeat counts, which are unique per replicate, so the resample indices are a different pseudo-random draw in every replicate and are independent of the data stream (they come from a different source and the data values never enter the hash). If ids were reused across replicates, every replicate in a cell would share one set of resamples, a single random draw would then be common to all of them, and the binomial MCSE would understate the true uncertainty. V3 proves the seeds are distinct, V4 shows production seeds behave like independent ones, V5 and V6 test serial and batch variance directly.

## 8. Decision rules fixed in advance

- **Selection:** spec §7 (sequential: per method find the smallest valid `(N, m)`; choose among qualifying methods by pilot power with the tie-break B1 > BCa > Tango > sign-flip). **If no method qualifies for a class with `N ≤ 5,000`:** the engine returns `inconclusive / unvalidated_class` for that class, the finding is reported as a product risk, **criteria are not relaxed**, and I stop and ask. If the winner has `N_MIN > 30` or `> 200`, spec §7.5 applies.
- **D4 (δ certifiability).** If `P(pass | A/A)` at `δ = 0.05, n = 100, r = 3` of the selected method is below 0.50 (P5 predicts this for binary scores), the spec states that **0.05 is not certifiable at pilot size for that kind of metric** and reports the smallest δ in {0.02, 0.03, 0.05, 0.10} that reaches 0.50 in the G4 cells. δ is **not** re-tuned after seeing results.
- **D5 (bootstrap size).** If C10 fails, B is raised to 20,000 for the selected BCa; if the cost then exceeds the spec §14 budget, I report it and ask.
- **D6 (Holm over BCa).** If the fallback rate is ≥ 5% in any G6 cell with `n ≥ 100`, or any p-value is not finite, then **Bonferroni on the fail side is the production rule for BCa** (spec §9); if B1 or Tango is selected the closed-form p-values are used with Holm.
- **Runtime fallback.** Before the full run, a timing pilot (one cell per size class) projects the wall time. If the projection exceeds 3 h on 4 workers, S is halved for bootstrap cells at n = 1,000 and 5,000 (to 2,000 and 1,000), the MCSE at a rate of 0.05 becomes 0.0049 (S = 2,000) and 0.0069 (S = 1,000), from the formula in arithmetic §1, and the thresholds stay.
- **Perf run:** only after the owner confirms the machine state; otherwise power state is recorded as "unverified". Simulation results do not depend on machine state (spec §14).

## 9. Simulation count and Monte Carlo error

| Cells                                  | S per cell | MCSE at a rate of 0.05 | MCSE at 0.10 (coverage 0.90) | MCSE at 0.50 |
| -------------------------------------- | ---------- | ---------------------- | ---------------------------- | ------------ |
| n ≤ 300                                | 10,000     | 0.0022                 | 0.0030                       | 0.0050       |
| n = 1,000                              | 4,000      | 0.0034                 | 0.0047                       | 0.0079       |
| n = 5,000                              | 2,000      | 0.0049                 | 0.0067                       | 0.0112       |
| G7 (n = 20,000; B1 500, BCa 200)       | 500 / 200  | 0.0097 / 0.0154        | 0.0134 / 0.0212              | 0.0224 / 0.0354 |
| CI smoke tier                          | 200        | 0.0154                 | 0.0212                       | 0.0354       |

(arithmetic §1.) All methods in a cell share its S (common random numbers). G5 uses 2,000 baselines × 20 candidates; G6 and G8 use S = 4,000 and S = 2,000 (G8 at B = 20,000). The smoke tier validates nothing statistically; it is a breakage guard.

## 10. Known weaknesses of the setup (stated in advance)

- The mechanisms encode my assumptions; results hold for these shapes only. **Not simulated:** clustered or templated cases, ordinal judge scales, informative missingness (OQ15), and baseline/candidate with different case populations.
- Sizes between the grid points (50, 200, …) are interpolated, not tested.
- The population estimand Δ is calibrated to ≤ 5·10⁻⁴ (heavy: Monte Carlo); a tiny calibration error shifts coverage by far less than the MCSE but is reported.
- Pass/fail uses point estimates against fixed thresholds across ≈ 500 cells; some cells near a threshold will be noise. "Marginal" cells (within 2 MCSE) are listed, and a method is not disqualified by a marginal cell **unless** it also fails in a neighbouring cell of the same shape.
- Normal approximations in P4, P5, P9, P10 ignore the variability of `s`; they are least accurate at n = 20–30.
- Single machine, one master seed: the spread is Monte Carlo error, not variation across hardware; the results are deterministic for a given Node version.

## 11. Not done in S1

Hard-gate statistics, OQ15 (errored attempts), OQ3/OQ13/OQ14 policies, a Q5 extension for within-case variance, a pilot with real suites.
