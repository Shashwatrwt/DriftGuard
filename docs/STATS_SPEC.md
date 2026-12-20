# S1 — Paired statistics engine (`packages/stats`): specification (r1, Phase 1)

Status: **DRAFT for owner review (2026-12-17). Nothing in this document is a result.** No code and no simulation exists yet. Every number below is either (a) arithmetic recorded in `docs/results/stats-spec-arithmetic.txt` (script included in that file) or (b) a proposal, labelled as such. The method choice, the minimum suite size `N_MIN` and the guard `m` are **outputs of a pre-registered simulation** (`docs/results/stats-hypotheses.md`); this spec fixes the procedure, not the winner.

Consumes: Q5 (`ScoreRepo.paired`, `packages/db/src/repo/types.ts:167-187`, ADR 0011). Feeds: the M5 verdict assembly (M1 spec §3.2, §3.B). Charter: `PROJECT_PLAN.md` §4.1.

Changes from the owner's Phase 1 review (all folded in): the selection procedure is sequential and not circular (§7); the simulation validates the production seed derivation with replicate-unique case ids (§8.3); the Holm fallback is Bonferroni (§9); behaviour for 5,001–100,000 cases is stated (§11.3); the performance run needs the owner's confirmation of power state (§14).

## 1. Scope

**In:** one pure TypeScript function from per-case paired means to a three-outcome decision for **one metric** (one check, one case selector), plus a combiner across metrics, plus power guidance. No DB, no I/O, no clock, no `Math.random`.

**Out (and why):**

| Out of scope                                         | Why                                                                                                                                                                               |
| ---------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Hard gates (zero tolerance, Q14), OQ3                | No statistics involved (plan §4.2.1). Hard items never enter the engine and are outside the Holm family.                                                                          |
| Errored attempts (OQ15)                              | Q4/Q5 exclude them (informative missingness, ADR 0011). **The engine's output must never be the sole verdict input**; M5 reads Q3/Q7 beside it.                                   |
| Judge calibration (M4), engine-version mismatch      | They produce `inconclusive` upstream of the statistics (M1 §3.2). The engine reports them nowhere.                                                                                |
| Baseline staleness (OQ14), `on_inconclusive` policy  | Policy, needs the runner and cache (M5). The engine supplies evidence only (§12).                                                                                                 |
| Optional stopping (re-running until the gate passes) | Determinism makes a rerun of the _same_ data reproducible; it does not stop a user from generating _new_ data until a check is green. Listed in §15; M5 should count runs per PR. |

## 2. Input contract

```ts
interface PairedInput {
  scale: 'binary' | 'continuous'; // what the check emits; binary = every attempt score is exactly 0 or 1
  items: ReadonlyArray<{
    caseId: string; // non-empty, unique
    baseline: { mean: number; nRepeats: number } | null; // Q5 shape
    candidate: { mean: number; nRepeats: number } | null;
  }>;
  delta: number; // margin, REQUIRED, 0 < delta < 1 (score units)
}
```

- It is `PairedScores.items` from Q5 plus `scale` and `delta`. `nPaired`, `nBaselineOnly` and `nCandidateOnly` are **recomputed** from `items`, not trusted.
- **Zod at the boundary** (CLAUDE.md): finite `mean` in [0,1] (tolerance 1e-9, then clamped); integer `nRepeats` ≥ 1; unique non-empty `caseId`; `delta` finite in (0,1); at most **100,000** items (the M1 `MAX_PLANNED_ATTEMPTS`, so more cases cannot exist). For `binary`, `mean · nRepeats` must be within 1e-9 of an integer and the mean is **snapped to `round(mean·r)/r`**: Postgres `avg(double precision)` may differ in the last bit with summation order (parallel aggregate), and the engine must not inherit that noise. Invalid input returns `err(...)` (`Result` from `@driftguard/core`), never a verdict.
- **Unpaired cases** (a `null` side) are excluded and **reported**: `nBaselineOnly`, `nCandidateOnly`, `pairedFraction = nPaired / (nPaired + nBaselineOnly + nCandidateOnly)`. S1 does not let coverage change a verdict (M5 decides whether low coverage means `inconclusive`; a revised case shows up as one baseline-only plus one candidate-only item, ADR 0004/0011).
- **Case weights.** Every paired case counts once, whatever its `nRepeats` (the estimand in §3). Unequal `nRepeats` between cases, or between sides of one case, are allowed and simulated (MCAR scenario, `stats-hypotheses.md` G3).
- Unit of analysis is the case; the engine has no attempt-level input (plan §4.1, ADR 0011).

**Two input classes**, because one candidate (Tango) only applies to one shape:

- **Class A:** `scale = 'binary'` and every paired `nRepeats` is 1 on both sides (case differences take only the values −1, 0, +1).
- **Class B:** everything else (binary with repeats, continuous).

Selection (§7) is done **per class**; production routes by the rule above.

## 3. Estimand

Let `μ_b(c)` and `μ_c(c)` be the expected score of case `c` under the baseline and candidate agent (the expectation is over the agent's own randomness across repeats). The **primary estimand** is the population-of-cases difference

> Δ = E_c [ μ_c(c) − μ_b(c) ] , candidate minus baseline,

and the per-case estimate is `d_i = candidate mean_i − baseline mean_i`, `Δ̂ = mean(d_i)`.

- Inference treats the suite as a **sample from a population of cases**. `Var(d_i) = τ² + w/r` (between-case spread of true differences plus within-case repeat noise), so a CI on `mean(d_i)` already contains both sources. This is why power is limited mainly by the number of cases, not repeats (plan §4.1).
- Rejected: the **fixed-suite estimand** (only repeat noise). It has a smaller variance but would need within-case variance, which Q5 does not carry for continuous scores, and it would claim more than the evidence supports for future cases. It is not simulated; coverage is evaluated for the population estimand only.
- Sign convention everywhere: positive = candidate better; regression is Δ < 0.

## 4. Hypotheses and outcomes

For margin δ > 0 and per-side error rate α (**α = 0.05, 90% two-sided CI; decided by the owner 2026-12-17**):

| Test            | H0              | H1     | Reject ⇒ outcome |
| --------------- | --------------- | ------ | ---------------- |
| Non-inferiority | H0_pass: Δ ≤ −δ | Δ > −δ | `pass`           |
| Inferiority     | H0_fail: Δ ≥ −δ | Δ < −δ | `fail`           |

Both are one-sided at α and are read from one two-sided `(1−2α)` interval `[lo, hi]`:

| Outcome        | Condition (after guards, §11)               | `reasonCode`                          |
| -------------- | ------------------------------------------- | ------------------------------------- |
| `pass`         | `lo > −δ`                                   | `ci_within_tolerance`                 |
| `fail`         | `hi < −δ`                                   | `ci_below_tolerance`                  |
| `inconclusive` | `lo ≤ −δ ≤ hi`                              | `ci_straddles_tolerance`              |
| `inconclusive` | `nPaired < N_MIN`                           | `insufficient_paired_cases`           |
| `inconclusive` | non-zero differences `< m`, or `sd = 0`     | `degenerate_variance` (new)           |
| `inconclusive` | `hi < −δ` but not confirmed after Holm (§9) | `multiplicity_unconfirmed_fail` (new) |

`pass` and `fail` are mutually exclusive because `lo ≤ hi`. M1 §3.2 reason codes are kept; the two new ones are additions M5 must store. Codes M1 lists for conditions the engine cannot see (`engine_mismatch`, `judge_not_calibrated`) are the assembler's.

`pass` is **evidence of non-inferiority**, not absence of evidence of regression: a small suite returns `inconclusive`, by design.

## 5. α and δ (resolves OQ5)

**α.** 0.05 per side (90% CI). Sensitivity only: α = 0.025 needs about 1.27× the cases for the same power at σ_d = 0.20, δ = 0.05 (arithmetic §3). Other levels are accepted by the engine but flagged `validated: false`; only 0.90 is simulated.

**δ is configured per metric, in absolute score units, with no default** (owner decision 2026-12-17; keeps M1 §3.1 "a tolerance has no default"). The engine API has no default either. The spec **recommends 0.05** as a starting value and requires the policy UI to show the table below.

- **Absolute, not relative.** A relative margin (`δ = 5% of the baseline mean`) is computed from a noisy baseline mean, so the margin itself moves from run to run and shrinks toward 0 for a metric near the floor, where nothing could ever pass. Cost of absolute: the same δ means different things at different baseline levels (δ = 0.05 on a metric at 0.95 lets the failure rate double, 5% to 10%; on a metric at 0.50 it is a 10% relative drop); the policy must say so. Per-metric δ is the mitigation.
- **Sensitivity (arithmetic, recorded in `stats-spec-arithmetic.txt` §3).** Cases needed for **80% power to pass when the true Δ = 0**, α = 0.05/side, iterated t:

| σ_d (SD of per-case differences) | δ = 0.02 | δ = 0.03 | δ = 0.05 | δ = 0.10 |
| -------------------------------- | -------- | -------- | -------- | -------- |
| 0.10                             | 156      | 70       | 27       | 8        |
| 0.15                             | 349      | 156      | 57       | 16       |
| 0.20                             | 620      | 277      | 101      | 27       |
| 0.30                             | 1,393    | 620      | 224      | 57       |
| 0.40                             | 2,475    | 1,101    | 397      | 101      |

- **What σ_d is realistic is a property of the data-generating mechanism, not a fact.** For the pre-registered base mechanism (`stats-hypotheses.md` §3; arithmetic §5), σ_d is 0.136–0.158 for beta scores with r = 3–5, 0.28–0.35 for binary scores with r = 5–3, and 0.60 for binary r = 1 (flip rate 0.36); the corresponding 80%-power suite sizes at δ = 0.05 are 47–64, 196–311 and 888. **Real suites may differ; the guidance output (§10) estimates σ_d from the user's own data.** My earlier plan quoted "≈132 cases at σ_d ≈ 0.23" as an example; it was an arithmetic illustration with an assumed σ_d, not tied to any mechanism, and is superseded by this table.

## 6. Candidate methods

All methods are deterministic functions of `(input, δ)` (§8). Let `n = nPaired`, `d_i` as in §3, `s` the sample SD of `d_i`.

| ID      | Method                                                                                                         | Role                                      | Applies to          |
| ------- | -------------------------------------------------------------------------------------------------------------- | ----------------------------------------- | ------------------- |
| **B0**  | Naive: `pass` if `Δ̂ > −δ`, else `fail`. Two outcomes, no interval.                                             | Wrong baseline (what most tools do)       | all                 |
| **B1**  | Paired t-interval on `d_i`: `Δ̂ ± t_{1−α, n−1} · s/√n`.                                                         | **Candidate** (closed form)               | all                 |
| **M1**  | Paired **BCa bootstrap**, resampling cases (variant below).                                                    | **Candidate**                             | all                 |
| **M2a** | Tango (1998) score interval for the paired-proportion difference.                                              | **Candidate**                             | Class A             |
| **M2b** | Sign-flip permutation test on `e_i = d_i + δ`: `pass` if the upper-tail p ≤ α, `fail` if the lower-tail p ≤ α. | Candidate, **predicted to be rejected**   | all (verdicts only) |
| B-PR    | **Attempts treated as independent:** `SE = s/√(Σ r_i)` instead of `s/√n`.                                      | Deliberate wrong baseline                 | simulation only     |
| B-PR2   | Attempt-level two-sample Welch test, unpaired, on all attempts.                                                | Deliberate wrong baseline                 | simulation only     |
| B2      | Unpaired Welch on case means (ignores pairing).                                                                | Shows what pairing buys                   | simulation only     |
| M1-pct  | Percentile bootstrap (no bias or acceleration correction).                                                     | Diagnostic: does BCa's correction matter? | simulation only     |

**M1 variant (BCa), fixed now.** Resample the `n` cases with replacement, `B = 4,000` times, statistic = mean of `d_i` (equal case weights). `z0 = Φ⁻¹((#{θ* < Δ̂} + 0.5·#{θ* = Δ̂}) / B)` (**mid-rank ties**, needed because many `d_i` are exactly 0 and ties are common); acceleration `a` from the jackknife (leave-one-case-out); BCa levels `Φ(z0 + (z0 + z)/(1 − a(z0 + z)))`; interval endpoints are **type-7 quantiles** of `θ*` (symmetric under `d → −d`, so swapping baseline and candidate mirrors the interval). Percentile alone is a comparator because M1 §11 flagged it as unreliable at small `n`. **Bootstrap-t is rejected:** its standard error is 0 on resamples whose `d_i` are all equal, which is likely with many zero differences. Resample indices are generated on the fly (no `n × B` array).

**M2a (Tango).** The score interval for `p_c − p_b` in paired binary data from the discordant-pair counts. The formulas are **not reproduced here from memory**; they are taken from the paper (DOI in §17) at implementation, and checked against an independent numerical restricted-MLE solution (Phase 2, §16). If the paper's worked example cannot be reproduced from the source, the spec says so.

**M2b (sign-flip).** Exact only for `H0: Δ = 0` with symmetric differences. At a margin −δ, with bounded and discrete scores, `d_i + δ` is **not** symmetric about 0, and when all `d_i = 0` the test returns `p ≈ 2⁻ⁿ` and would pass on no information. It is simulated to document that, not expected to qualify. Exact enumeration for `n ≤ 16`, otherwise a fixed sign matrix (seeded as §8). It yields verdicts and p-values, not an interval: to be selectable it would additionally need a CI by test inversion, specified by amendment if it ever won.

**Why B-PR is a legitimate wrong baseline.** It uses exactly the information Q5 carries. Its interval is too narrow by a factor √r for any data. At the margin, `P(false pass) = P(Z > 1.645/√r)` and the nominal 90% interval covers with probability `2Φ(1.645/√r) − 1`: **0.171 / 0.658 at r = 3, 0.231 / 0.538 at r = 5**, and at r = 1 it equals B1 exactly (arithmetic §2). B0's false-pass probability at the margin is 0.5 for any symmetric estimator.

## 7. Method selection procedure (sequential, fixed before any run)

`C1–C3` are defined in `stats-hypotheses.md` §5 (validity); **validity cells** are every simulated cell whose true Δ is 0 or −δ. Applying `N_MIN` and the guard `m` only turns decisions into `inconclusive`, so **all `(N, m)` pairs are evaluated post hoc from one simulation run** (the raw output stores the unguarded verdict and the non-zero-difference count per replicate).

For each class (A, B) separately:

1. **Per method.** For each candidate method `M` and each pair `(N, m)` with `N ∈ {20, 30, 100, 300, 1000, 5000}` and `m ∈ {0, 5, 10, 20}`: the pair is **valid** iff `M`, with the guard `(n ≥ N and non-zero differences ≥ m)` applied to every replicate, meets C1, C2 and C3 in **every validity cell of the class with `n ≥ N`**. (C3 is evaluated on the replicates that pass the guard, and the unconditional coverage is reported beside it.)
2. **Per method, smallest pair.** `M` **qualifies** with the lexicographically smallest valid `(N, m)` (smallest `N`, then smallest `m`). A method with no valid pair does not qualify.
3. **Choose among qualifying methods.** Score each by its **pilot power**: the mean P(pass | A/A) at δ = 0.05 over the pilot cells (n ∈ {30, 100, 300}; class B: r ∈ {3, 5}, both scales; class A: binary r = 1), **at the method's own `(N, m)`** (so cells below its `N` contribute 0). The highest wins. A difference smaller than `2·√(MCSE_a² + MCSE_b²)` of the cell-averaged rates is a **tie**; ties go by simplicity: **B1 > M1 (BCa) > M2a (Tango) > M2b**. (B1 first because it is closed form and uses no random numbers; the MCSE is the conservative independent-samples one even though methods share replicates.)
4. **If no method qualifies for a class** with `N ≤ 5,000`: no method is validated for that class. The engine then returns `inconclusive` / `unvalidated_class` for it, `N_MIN` is reported as "greater than 5,000", it is a **product-risk finding** in the ADR and the README, and **the criteria are not relaxed**; I stop and ask the owner. Validity beyond 5,000 cannot be established by this study (§11.3).
5. **Product-risk flag.** If the winning `N_MIN > 30`, suites of 20…`N_MIN − 1` cases can never be gated; if `N_MIN > 200`, pilot-size suites (30–200) cannot be gated at all. Either is reported as a finding (plan §2 states the risk), not tuned away.
6. **The published `N_MIN` and `m`** are written into this spec by a dated amendment and into ADR 0014 after the run. **Before the run, the provisional `N_MIN` is 20** (the smallest simulated suite) **and `m` is 0**; step 2 can only raise them.

Intermediate sizes (for example 50 or 200) are assumed to behave like their simulated neighbours; they are not simulated (§15).

### 7.6 Amendment 2026-12-19: the selected configuration

Written after the full simulation, by the dated amendment that step 6 above calls for. Nothing above this subsection is changed. The "provisional 20" and "provisional 0" in step 6, §11.1 and §11.2 are superseded for the shipped engine by the table below and are left as written.

| Class                                             | Method | `N_MIN` | `m` |
| ------------------------------------------------- | ------ | ------- | --- |
| A (binary scale, one repeat per case)             | B1     | 30      | 0   |
| B (every other input: continuous, or repeats > 1) | B1     | 300     | 0   |

It is `CLASS_CONFIG` in `packages/stats/src/analyze.ts`. Source: `docs/results/stats-results.md` section 5 (D1–D6) and ADR 0014.

- **Strict reading of §7.2 (owner's decision, 2026-12-19).** A pair `(N, m)` is valid iff C1–C3 hold in **every** validity cell of the class with `n ≥ N`. The marginal-neighbour sentence of `stats-hypotheses.md` §10 (a cell within 2 MCSE of a threshold does not disqualify a method unless a neighbouring cell of the same shape also fails) is **not** applied. Why: the strict rule is the one fixed before any data existed and implemented before the run; the two readings give different Class A winners (B1 at `N_MIN` 30 strictly, Tango at `N_MIN` 20 under §10), so adopting the reading after seeing which one favours a method would be a post hoc choice. Under the strict reading B1 and Tango differ in pilot power by 0.00003 (tie margin 0.0068), so the simplicity order of step 3 gives B1. Class B is B1 under both readings.
- **`N_MIN` 300 for Class B is a documented product limit (the §7.5 flag, accepted by the owner).** Suites of 30–299 cases are never gated: they get `inconclusive / insufficient_paired_cases` together with the power guidance of §10, which says how many cases the metric would need. For Class A, suites of 20–29 cases are never gated.
- **Its cause.** At `N = 100` B1 violates C1 and C3 in two cells, both the stress shape `zv80` (80% of cases deterministic) at Δ = −δ: P(pass) 0.0846 (binary) and 0.0856 (beta) against the 0.075 limit, with an MCSE of 0.0028, so 3.4 MCSE above the limit and not marginal. No `m` helps: `m` = 5, 10 and 20 leave 4, 2 and 2 violations at `N = 100`. At `N = 300` there is none, so `N_MIN` is 300 and `m` stays 0.
- **What this is not.** `N_MIN` is a statement about the simulated grid, not a measured property of real suites (OQ13). It is blunt: it gates by suite size alone, not by whether a particular suite is mostly deterministic, so it also withholds a verdict from suites that would have been fine at `n < 300`. A data-driven guard is a follow-up experiment (ADR 0014), not part of this amendment.
- **Evidence.** The claim of §11.3 holds as written: C1–C3 held in every simulated cell of the class at or above its `N_MIN`, for the simulated mechanisms only. Where the numbers are, and which recorded cells describe the verdict logic at a different `N_MIN` than the shipped one: ADR 0014, "Evidence and the shipped engine".

## 8. Determinism

### 8.1 Guarantee and its limit

Identical `(input, δ, ENGINE_VERSION)` ⇒ identical output bits on the same Node major. Cross-major drift in V8's `Math.log`/`exp` is possible; M1 already maps an `engine_version` mismatch to `inconclusive`. The residual flip risk is an interval bound within about 1e-15 of −δ; stated, not hidden.

### 8.2 Seed derivation (production)

```
seed = SHA-256( canonicalJson({
  engine: ENGINE_VERSION, method: 'bca', B,
  cases: sorted by caseId of [ caseId, min(rb, rc), max(rb, rc) ]      // repeat counts only
}) )                                                                   // first 16 bytes = xoshiro128** state
```

- **It does not hash the means.** An aggregate that differs in the last bit (parallel `avg`) would otherwise reseed the bootstrap and could flip a borderline verdict on a CI rerun.
- It hashes ids and repeat counts, so the resample indices are **independent of the score values**: a small change of a score moves the interval smoothly and the same suite re-uses the same resamples for every PR (common random numbers). The sorted pair `(r_b, r_c)` makes the seed swap-invariant.
- Cases are **sorted by `caseId` before any hashing or summation**, so permuting `items` changes nothing (bit-identical).
- PRNG: **xoshiro128\*\*** (32-bit), state from the hash (the all-zero state is impossible in practice and is replaced by a fixed constant, with a test). Bounded integers by **rejection sampling** (no modulo bias). `Math.random`, `Date`, `process`, `fs`, `net` are banned by lint in `src`.
- "Non-zero difference" means `|d_i| > 1e-9`, never `≠ 0`, for the same last-bit reason.

### 8.3 What the simulation must prove about its own independence

Sharing a seed across replicates would correlate them and make the Monte Carlo standard errors too small. Therefore:

- The simulation calls the **production** `analyze` with **replicate-unique case ids** (`<cellId>:<replicate>:<i>`), so the production seed derivation is exercised unchanged and every replicate gets a different seed. No seed override exists on the public API; the independently salted check (V4 below) uses the internal `analyzeInternal` with a seed override (`src/internal.ts`, not exported from the package index; `sim/internal-runs.ts` is the only simulation file allowed to use it), and tests assert both.
- Data come from a separate generator stream seeded `SHA-256(masterSeed, cellId, replicate, "data")`; the bootstrap stream is seeded from the case ids. The two do not share state.
- Verified, with pass criteria, in `stats-hypotheses.md` §7 (harness checks V1–V6): all bootstrap seeds across the whole run are distinct; the verdict rate with production seeds matches the rate with an independently salted seed within `2√2·MCSE` on check cells (this also yields the **bootstrap-noise flip rate**: how often two independent seeds disagree); the lag-1 autocorrelation of the verdict indicators is within `4/√S`; and the empirical batch variance of each rate matches the binomial formula on average. Any failure invalidates the affected results before they are used.

## 9. Multiple metrics per verdict

A verdict has `K` statistical items (one per metric); hard items are outside the family.

- **Pass side: intersection–union.** Overall `pass` needs **every** statistical item to `pass`, each at level α. The overall type-I error stays ≤ α with no adjustment (Berger 1982); power falls as K grows and the cost is more `inconclusive`, never more wrong passes. Adjusting here would only cost power.
- **Fail side: Holm** (Holm 1979) over the `K` one-sided p-values for H0_fail: sort ascending, reject `p_(j)` while `p_(j) ≤ α/(K − j + 1)`. An item whose unadjusted rule says `fail` but is not rejected becomes `inconclusive / multiplicity_unconfirmed_fail`. It can never become `pass` (`hi < −δ` implies `lo < −δ`).
- **Overall:** worst item, `fail > inconclusive > pass` (M1 §3.2).
- **p-values.** B1: closed form from the t distribution. M2a: from the score statistic. BCa: **inversion of the BCa level map** at `q = G(−δ)` (the bootstrap CDF with mid-ranks): `w = Φ⁻¹(q) − z0`, `z = w/(1 + a·w) − z0`, `p_fail = 1 − Φ(z)`.
- **Documented fallback: Bonferroni on the fail side.** _(Implementation refinement, disclosed: instability is only considered for items the interval rule calls `fail`. An item that is not a `fail` candidate has `p ≥ α` and sorts after every candidate, so it is treated as `p = 1` and its BCa inversion is never computed or tested; the fallback can therefore not be triggered by an item that cannot affect the Holm decision. Spec text below is otherwise unchanged.)_ If, for any item in the family, the BCa inversion is **unstable** — `z0` not finite, `1 + a·w ≤ 0` (the level map is not monotone), `q` outside `[1/(B+1), B/(B+1)]` (−δ outside the resampled range, so no resolution), `K/α` exceeding what `B` can resolve (`α/K < 5/B`), or the forward map at the inverted `p` does not reproduce `−δ` to within 1e-9 on the quantile scale — then **the whole family** switches to Bonferroni: item `k` fails iff its upper BCa limit at one-sided level `α/K` is below −δ. Bonferroni never rejects more than Holm, so the fallback is conservative on the error rate and costs power only. The output records `multiplicity: 'holm' | 'bonferroni_fallback'` and the reason. The simulation reports the fallback rate (`stats-hypotheses.md` G6).

## 10. Power guidance

For one item, with `σ̂ = s`, `n`, and `t_n = t_{1−α, n−1}`, `z_p = Φ⁻¹(power)`, target `power` = 0.80 (parameter):

| Output                                       | Definition                                                                                                                                                                                                                                                     |
| -------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `sdDiff`                                     | `σ̂`                                                                                                                                                                                                                                                            |
| `changeRate`                                 | fraction of paired cases with `\|d_i\| > 1e-9`. For binary r = 1 this is the **flip rate** and `σ̂² = flip − Δ̂²`.                                                                                                                                               |
| `nNonzero`                                   | count behind `changeRate` (also the guard input, §11.2)                                                                                                                                                                                                        |
| `certifiableDelta`                           | smallest δ for which an A/A suite of this size passes with the target power: `(t_n + z_p)·σ̂/√n`                                                                                                                                                                |
| `mde`                                        | smallest true regression that is called `fail` with the target power at the configured δ: `δ + (t_n + z_p)·σ̂/√n`                                                                                                                                               |
| `nNeeded`                                    | cases for the target power to **pass** at Δ = 0 for the configured δ: `((t + z_p)·σ̂/δ)²`, t iterated on `n − 1`                                                                                                                                                |
| `nNeededConservative`                        | the same with `σ̂·(1 + z_{0.80}/√(2(n−1)))`, an approximate upper bound on σ (normal approximation of the SE of `s`; to be checked, C5b)                                                                                                                        |
| `varianceSplit` (binary, all `nRepeats ≥ 2`) | `τ̂² = s² − mean_i[ m_b(1−m_b)/(r_b−1) + m_c(1−m_c)/(r_c−1) ]` clipped at 0, within term `ŵ = s² − τ̂²`; then `nNeeded(r')` for `r' ∈ {1,3,5,10,∞}` using `τ̂² + ŵ·r/r'`. Shows when more repeats stop helping (the `r' = ∞` row needs `((t+z_p)²·τ̂²)/δ²` cases). |

- For binary scores with `nRepeats ≥ 2`, the unbiased within-case variance of a mean is `m(1−m)/(r−1)`, so the split needs only Q5's fields. **For continuous scores and for `r = 1` the split is not estimable from Q5**; the output says `estimable: false`. A Q5 extension carrying one within-case variance per case (still one row per case, so ADR 0011 holds) is proposed for M5, not done here.
- `σ̂` is itself noisy at small `n`. That is why the conservative variant exists, and why guidance accuracy is a falsifiable criterion (C5, C5b), not an assumption.
- Guidance is arithmetic on `σ̂`; it is not a verdict and never changes one.

## 11. Minimum n, guards, validated range

### 11.1 N_MIN

`nPaired < N_MIN` ⇒ always `inconclusive / insufficient_paired_cases`. `N_MIN` is per class, **provisionally 20**, raised only by §7. The Zod boundary does not reject small inputs; it returns a verdict, so a 3-case suite gets an explanation, not an error. `nPaired < 2` has no variance and is `inconclusive` too.

### 11.2 Degenerate-variance guards (map to `inconclusive` only; can never raise an error rate)

- **R-DEG (not tunable):** every `d_i` equal **within 1e-9** (`max d − min d ≤ 1e-9`, the same tolerance as "non-zero" below, so floating-point noise in an otherwise constant difference cannot defeat the guard) ⇒ `inconclusive / degenerate_variance`, whatever the common value. A zero-width interval is the signature of deterministic or replayed data (M1 §11 "replay degeneracy"), not evidence.
- **BCa unusable interval:** if `z0` is not finite (the bootstrap distribution lies entirely on one side of the estimate) or the level map is not monotone, the BCa interval is not trusted ⇒ the same outcome `inconclusive / degenerate_variance`; it is reported in `guard.degenerate` and can only cost power.
- **Non-zero-difference guard `m`:** fewer than `m` paired cases with `|d_i| > 1e-9` ⇒ the same outcome. `m` is chosen by §7 from `{0, 5, 10, 20}`; provisional 0.

### 11.3 Behaviour outside the validated range

The simulation validates **n = 20 … 5,000** (`stats-hypotheses.md` G1–G6). The engine accepts up to **100,000** (the M1 run cap).

| n                 | Behaviour                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| ----------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `< N_MIN`         | `inconclusive` (§11.1).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `N_MIN … 5,000`   | The class's selected method, `validated: true`. Claim: the criteria C1–C3 held in every simulated cell of the class at or above `N_MIN`, for the simulated mechanisms only. Sizes between simulated sizes are interpolated, not tested.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| `5,001 … 100,000` | **The same method, unchanged**, with `validated: false` and `validatedRange: [20, 5000]` in the output; the verdict is **not** forced to `inconclusive` (a larger suite is better evidence, and forcing it would punish exactly the users with the most data). **Claimed:** nothing about its error rates beyond what the asymptotic theory gives; the method is a smooth function of a mean, so I expect the large-n behaviour to be no worse than at 5,000, **an expectation, not a result**. **Not claimed:** coverage, error rates or power at these sizes. An informational spot check at n = 20,000 (no pass/fail criteria; `stats-hypotheses.md` G7) and the performance run at n = 100,000 (§14) are the only evidence. M5 must show `validated: false` in the PR check. |
| `> 100,000`       | Rejected by Zod (cannot occur under the M1 cap).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## 12. Open questions

| OQ       | Resolution                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| -------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **OQ5**  | **Resolved here:** absolute δ in score units, required per metric, **no default**; 0.05 recommended with the §5 table; relative δ rejected with reasons. Not a change to M1 §3.1.                                                                                                                                                                                                                                                                     |
| **OQ3**  | **Deferred to M5** (hard-gate semantics: absolute vs baseline-relative, waivers). Reason: it concerns how hard findings are assembled and displayed, not any statistic. **What S1 fixes:** hard cases never reach the engine (the Q4 filter), hard items are outside the Holm family, and overall = worst item. M1's recommendation on record (absolute, waivers later) is unchanged.                                                                 |
| **OQ13** | **Deferred to the pilot, not decided by me.** There is no user and no real suite, and inventing a "realistic" size would be fabricating a fact (CLAUDE.md rule 5). **Why that does not block S1:** the simulation covers 20–5,000 cases and 1–5 repeats, so the method choice and `N_MIN` do not rely on a guessed size; they only determine how much of the pilot range (30–200) is gateable. Revisit with real σ̂ values from the first pilot suite. |
| **OQ14** | **Deferred to M5** (baseline refresh and staleness policy needs the runner and cache). **Evidence supplied by S1:** scenario G5 runs one baseline against 20 candidate runs and reports how verdict errors cluster (a lucky or unlucky baseline repeats across PRs); the engine takes no position on baseline age.                                                                                                                                    |
| OQ15     | Out of scope; see §1.                                                                                                                                                                                                                                                                                                                                                                                                                                 |

## 13. Output contract (maps to M1 §3.B)

```ts
interface ItemAnalysis {
  outcome: 'pass' | 'fail' | 'inconclusive';
  reasonCode: string; // verdict_items.outcome / reason_code
  estimate: number;
  ciLow: number;
  ciHigh: number;
  ciLevel: number; // comparisons.estimate / ci_low / ci_high / ci_level
  sdDiff: number; // comparisons.sd_diff
  nPaired: number;
  nBaselineOnly: number;
  nCandidateOnly: number;
  pairedFraction: number;
  tolerance: number; // verdict_items.tolerance (= delta)
  method: { id: string; B?: number; seedHex?: string; alpha: number }; // comparisons.method / method_params
  guard: { nMin: number; m: number; nNonzero: number };
  validated: boolean;
  validatedRange: [number, number];
  pFail: number | null; // for Holm
  power: PowerGuidance; // verdict_items.mde / n_needed / power jsonb (§10)
  engineVersion: string;
}
function analyze(input: PairedInput): Result<ItemAnalysis, InputError>;
function combine(items: readonly ItemAnalysis[]): {
  outcome: 'pass' | 'fail' | 'inconclusive';
  items: ItemAnalysis[]; // outcomes after the Holm / Bonferroni step
  multiplicity: 'holm' | 'bonferroni_fallback' | 'none';
};
```

`seedHex` is output so a verdict can be reproduced and so the simulation can check seed distinctness (§8.3); there is no input to set it.

## 14. Performance budget (proposal, measured in Phase 2)

Single call, one core, Node 26, warm (after a discarded warm-up), `p95` over at least 30 timed calls. These are **proposals**; Phase 2 reports measured values against them, misses included.

| Path                         | n = 200 | n = 5,000 | n = 100,000                     |
| ---------------------------- | ------- | --------- | ------------------------------- |
| B0, B1, M2a (analysis only)  | 1 ms    | 5 ms      | 50 ms                           |
| `analyze` incl. Zod, B1 path | 5 ms    | 50 ms     | 500 ms                          |
| M1 BCa, B = 4,000            | 50 ms   | 1,000 ms  | 20,000 ms (runs in a worker)    |
| Peak extra heap, BCa         | —       | —         | ≤ 64 MB (no `n × B` allocation) |

- **The perf run is machine-state dependent** (unlike the simulation, whose output is a deterministic function of code, Node version and master seed). **Before running it I ask the owner.** Power state, other load and thermal state are recorded as **"unverified" unless the owner confirms them**; the environment file follows M1 §9.2 (CPU, cores, RAM, OS/WSL2, Node version).
- Simulation wall-clock is not a performance claim.

## 15. Known limits (carried into the ADR and README)

- **Cases are assumed independent.** Near-duplicate, templated or clustered cases understate variance; the engine has no cluster id. Not simulated.
- **Only the simulated mechanisms are validated** (binary and beta scores; heterogeneity, ceiling, zero-variance, sparse-regression, correlation and MCAR-missing shapes). Ordinal judge scales and informative missingness (OQ15) are not.
- **Sizes between grid points** (for example 50 or 200) are interpolated.
- **Optional stopping:** rerunning a stochastic candidate until it passes defeats the error rate; determinism does not prevent it (M5: count runs per PR).
- **Replay-vs-replay** comparisons have zero variance; R-DEG catches the all-equal case only, M5 must still refuse them (M1 §11).
- **Model drift** under one config changes the population between baseline and candidate; the engine cannot see it.
- **Shared baseline noise** (OQ14): per-PR error rates are valid conditional on nothing; across PRs the errors are correlated (G5 measures how much).
- **Numerics** are per Node major (§8.1).
- **G5 uses independent candidate agents** (one baseline run, 20 candidates with their own case-level shocks and attempts). The shared-baseline correlation in the P10 derivation (ρ ≈ 0.5 between estimates of two PRs) assumed two same-size runs; whether the simulated clustering matches that figure is exactly what P10 can falsify, and a mismatch is a finding about the derivation, not a harness fault.

### M5 backlog (carried forward from S1; none of these is decided here)

- **How low paired-case coverage affects a verdict.** S1 reports `nBaselineOnly`, `nCandidateOnly` and `pairedFraction` but never lets them change an outcome. M5 must decide what a low `pairedFraction` means (for example a revised suite, errored attempts under OQ15, or a candidate that dropped hard cases): a threshold below which the verdict is `inconclusive`, whether the excluded cases are shown by name, and whether informative missingness needs its own warning. The simulation only covers completely-random missingness (`mcar`, 10% of attempts).
- A Q5 extension carrying one within-case variance per case (§10), so the repeats-versus-cases split is estimable for continuous scores.
- Counting runs per PR (optional stopping, above), baseline refresh and staleness (OQ14), hard-gate semantics (OQ3), errored attempts (OQ15), and showing `validated: false` in the PR check (§11.3).

## 16. Phase 2 outline (needs a separate approval; unchanged from the approved plan except as noted)

- Package `packages/stats` (deps: `@driftguard/core` for `canonicalJson`, `sha256Hex`, `Result`; `zod`; no new dependency). Layout, files and the implementation order (foundations → B1 → B0/comparators → BCa → Tango/sign-flip → decision/Holm/power → simulation → ADR 0014) as in the approved plan.
- **Fixtures** are hand-computed and, where an independent oracle is needed, cross-checked against a scratch venv with pinned `numpy`/`scipy` (outside the repo; nothing in `package.json` or the lockfile). _Resolved 2026-12-17: the owner installed `python3-venv`; versions, commands and date are in the header of `src/oracle-fixtures.ts` and in `docs/results/stats-oracle.txt` (generator: `docs/results/stats-oracle.py`)._
- **Invariants tested:** swapping sides mirrors the interval (within 1e-12 for BCa, exact for B1; the seed is bit-identical); permuting cases is bit-identical; identical sides, or every `d_i ≥ 0`, never fail; scaling every `nRepeats` with the same means leaves the interval unchanged; B-PR violates that invariant (this is the sabotage proof) ; monotone in δ and in a uniform shift of the candidate; Holm with K = 1 equals the unadjusted rule; golden determinism file; guards map to `inconclusive` only. **"A/A never fails" is an invariant only for identical inputs or `d_i ≥ 0`**: two independent A/A runs can fail, which is a simulated rate (C2), not a unit property.
- **CI smoke simulation** (about 4 cells, S = 200, seconds): golden fingerprint, and B-PR's margin false-pass exceeds B1's at r = 5. Statistically it validates nothing (S = 200 is 1.6 MCSE from the C1 threshold); it only guards against breakage.
- **Sabotage** (in a copy outside the repo, results in `docs/results/stats-sabotage.txt`): B-PR in place of B1 must break the repeat-scaling test and the smoke check; removing the guard must let an all-zero fixture pass and a test must catch it; removing the case sort must break the permutation test; strict `<` instead of mid-rank for `z0` must break the mirror test; `Math.random` in `src` must fail lint.
- Raw results: `docs/results/stats-sim-raw.jsonl` (canonical JSON, one line per cell, per-cell aggregates and harness counters rather than one row per replicate: a full run would otherwise be ~10⁷ rows; **the pre-registration said `.csv`**, this is a format change, not a change of what is measured), `stats-sim-run.txt`, `stats-sim-timing.txt`, `stats-perf.txt`, `stats-sabotage.txt`, `stats-verify.txt`. M1 spec §12 gets one-line pointers for OQ3, 5, 13, 14. CLAUDE.md is not edited by me; the Commands lines go in the final message.

## 17. References

Verified against search results on 2026-12-17 (not against the paper itself unless stated):

- Holm, S. (1979). A simple sequentially rejective multiple test procedure. _Scandinavian Journal of Statistics_ 6(2), 65–70. Journal, volume, issue and pages confirmed by several independent listings.
- Tango, T. (1998). Equivalence test and confidence interval for the difference in proportions for the paired-sample design. _Statistics in Medicine_ 17(8), 891–908. DOI `10.1002/(SICI)1097-0258(19980430)17:8<891::AID-SIM780>3.0.CO;2-B` (from a CRAN vignette). **The formulas must be taken from the paper, not from secondary sources.**
- Morris, T. P., White, I. R., Crowther, M. J. (2019). Using simulation studies to evaluate statistical methods. _Statistics in Medicine_ 38(11), 2074–2102. DOI `10.1002/sim.8086`; open access (PMC6492164). ADEMP framework and Monte Carlo standard errors.

**Confirmed via secondary sources (reference lists), publisher pages not checked** (details as supplied by the owner on 2026-12-17; I have not seen the papers):

- Efron, B. (1987). Better bootstrap confidence intervals. _Journal of the American Statistical Association_ 82, 171–200 (with comments and rejoinder). BCa.
- Berger, R. L. (1982). Multiparameter hypothesis testing and acceptance sampling. _Technometrics_ 24(4), 295–300. Intersection–union tests.
- Bradley, J. V. (1978). Robustness? _British Journal of Mathematical and Statistical Psychology_ 31, 144–152. The **0.075 threshold (1.5α) is defined on its own terms** in the hypotheses file (§5), "cf. Bradley 1978"; the paper's exact liberal criterion has not been checked and nothing here depends on it.

**Code, not a paper:**

- xoshiro128\*\* (Blackman and Vigna): the reference C source was downloaded from `https://prng.di.unimi.it/xoshiro128starstar.c` on 2026-12-17, read in full, and `rotl`/`next` were compiled verbatim with gcc to generate the test vectors in `src/rng.test.ts` (driver and output in `docs/results/stats-verify.txt`). The accompanying paper was not consulted and is not cited.

**Tango (1998), formulas:** the score interval in `src/methods/tango.ts` was **derived from the likelihood and verified against a numerical restricted maximum-likelihood optimiser** (`docs/results/stats-oracle.txt`), not copied from the paper. **The paper's worked example was not checked** (no access to the source), so agreement with the published method rests on the independent optimiser, not on the paper.

## 18. Decisions needed from the owner

1. **Oracle for fixtures** (new): the agreed SciPy scratch venv cannot be created here. Options: (a) allow downloading a pip bootstrap into the scratchpad (runs downloaded code, so I ask first), (b) you install `python3-venv` or `uv` yourself, (c) proceed with published tables, hand arithmetic and a stdlib second implementation (weaker: both from me).
2. **Perf run** (§14): ask before running; is the laptop on mains and idle, or record "unverified"?
3. **Review items** I defaulted (overturn any): `N_MIN` provisional 20; `B = 4,000`; M2 = Tango for Class A with sign-flip kept as a predicted loser; estimand = population of cases; α other than 0.05 unvalidated; unpaired coverage does not change the verdict in S1; absolute δ only.
