# ADR 0006: `gate_mode` and `tags` are independent

Status: accepted (M1b-2a, implemented part only). Spec: `docs/M1_SPEC.md` §3.A, §5 (Q4, Q4t, Q14), §8.3
"`gate_mode` vs `tags`", OQ7 (resolved) and OQ3 (deferred to M5).

## Context

A case can be gated two ways: by tolerance over many cases (a statistical metric) or with zero tolerance (a
hard gate, for example a security case that must never fail). Separately, a case can be about something
(`security`, `billing`). A security _suite_ of 200 cases is naturally one statistical metric ("did the pass rate
drop?"), while three critical security cases must each pass every time. If one field encoded both, one of those
two needs would be impossible.

## Decision (what M1 implements)

- `cases.gate_mode` (`statistical` | `hard`, `CHECK`) says **how** the case is gated; `cases.tags`
  (`text[]`, free-form) says **what** it is about. Neither is derived from the other; all four combinations
  exist and are tested.
- Both are part of `content_hash` (tags as a sorted set). Changing either creates a new revision and so a new
  run `suite_hash`; the change is visible in pairing as one unpaired case on each side. Writing the same
  content again (tags in a different order, duplicates) creates nothing.
- **Q4** reads `statistical` cases only, whatever their tags. **Q4t** is Q4 restricted to cases carrying one
  tag (`tags @> ARRAY[$tag]::text[]`). A `hard` case is never in Q4/Q4t/Q5, even if it carries the tag.
- **Q14** (`scores.hardGateFindings`) reads `hard` cases only, whatever their tags, and reports one finding
  per problem: `attempt_errored` (the attempt errored; no check result is expected, `checkName` is null),
  `check_failed` (`passed = false`) and `check_error` (the check itself errored). An errored attempt is
  reported once, as `attempt_errored`; the error results it may carry are consequences, not further findings.
  Ordered by case id, repeat index, check name. A failing _statistical_ case is never a finding here.
- No GIN index on `tags`. It is built only if Q4t misses its budget (experiment E7, M1b-2b).

## Not decided here (M5)

What "hard" means for a verdict (absolute zero tolerance vs relative to the baseline, waivers, how a hard
finding blocks a PR) is OQ3, decided at the start of the M5 verdict design. M1 stores the mode and exposes
the scan; it does not define a verdict. The metric definition "a check plus a case selector (all statistical
cases, or those with a given tag)" is also M5; Q4/Q4t are its read side.

## Rejected alternatives

- **Derive the gate from a tag** (`security` ⇒ hard). Makes a security suite unusable as a statistical metric
  and turns a label into behaviour: tagging a case would silently change how it gates.
- **A `hard` case as a statistical case with threshold 1.0.** Averages hide a single failure among many
  repeats; the point of a hard gate is that one failure counts.
- **A separate `suites` or `gates` table.** More joins on the hot path for a label that two columns carry.

## Consequences

Flipping a case between modes is a content change (new revision, new `suite_hash`), so baselines cached for
the old suite are not reused: correct, because the case is gated differently now.
