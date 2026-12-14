# Competitor matrix (M0 gate: must be reviewed by the owner)

Status: **FILLED, AWAITING OWNER REVIEW.** All cells come from each tool's own official documentation, pricing pages, or official GitHub repositories, accessed **2026-12-14**. Blogs, vendor "articles", and third-party pages were deliberately excluded. Per `CLAUDE.md` rule 5, a verdict here means "documented / not documented on the official pages checked on that date". It does not mean "the product can / cannot do this".

Legend:

- **Supported**: the docs explicitly describe the capability.
- **Partial**: the docs describe something related, but a stated key element is missing.
- **Not found**: the plausible official pages were checked and nothing was found.
- **unverified**: the page could not be loaded or the evidence was ambiguous.

Cell IDs (e.g. `PF-1b`) point to the evidence section below.

| Capability (maps to differentiator)                                      | Promptfoo                                                 | Braintrust                                            | Langfuse                                            | LangSmith                                                        |
| ------------------------------------------------------------------------ | --------------------------------------------------------- | ----------------------------------------------------- | --------------------------------------------------- | ---------------------------------------------------------------- |
| Repeated runs, N per case (§4.1)                                         | Supported `PF-1a`                                         | Supported `BT-1a`                                     | Not found (docs say unsupported) `LF-1a`            | Supported `LS-1a`                                                |
| Paired comparison with confidence intervals / significance (§4.1)        | Partial: single-group Wilson CI, no paired CI `PF-1b`     | Partial: paired per-case deltas, no CI `BT-1b`        | Partial: comparison view, no CI `LF-1b`             | Partial: paired regression flags + std dev, no CI `LS-1b`        |
| Gate a PR on statistical evidence, not one sample (§4.1)                 | Not found (fixed pass-rate gate only) `PF-2`              | Not found (regression-count / cutoff gate) `BT-2`     | Not found (fixed threshold gate only) `LF-2`        | Not found (fixed threshold gate only) `LS-2`                     |
| Judge agreement with human labels reported per rubric, e.g. kappa (§4.2) | Partial: manual export workflow, no metric `PF-3`         | Partial: guidance only, no metric `BT-3`              | **Supported**: Cohen's kappa, Pearson, F1 `LF-3`    | Partial: % alignment per evaluator, no kappa `LS-3`              |
| Built-in prompt-injection / exfiltration suites on every change (§4.3)   | Partial: suites built in; CI examples non-blocking `PF-4` | Not found (cookbook recipe only) `BT-4`               | Not found (runtime monitoring only) `LF-4`          | Partial: private-beta red teaming, manual, cloud only `LS-4`     |
| Record/replay for deterministic, near-free CI runs (§4.4)                | Partial: TTL disk cache, not fixtures `PF-5`              | Partial: per-user gateway cache, 1-week TTL `BT-5`    | Not found (gateway: "no caching") `LF-5`            | **Supported** (pytest cassettes); Vitest/Jest unverified `LS-5`  |
| GitHub PR check / comment                                                | Supported (PR comment) `PF-6`                             | Supported (PR comment + status check) `BT-6`          | Supported (PR comment, fails job) `LF-6`            | Partial (example repo workflow only) `LS-6`                      |
| Self-hostable                                                            | Supported, single-user limits; full on-prem paid `PF-7`   | Partial: data plane only, Enterprise `BT-7`           | Supported (core free, MIT) `LF-7`                   | Supported, Enterprise add-on only `LS-7`                         |
| Licence and pricing model                                                | MIT core; free Community + custom Enterprise `PF-8`       | Proprietary SaaS, OSS SDKs; $0 / $249 / custom `BT-8` | MIT core + `ee/` licence; cloud $0–$2,499/mo `LF-8` | Proprietary platform, MIT SDK; $0 / $39 per seat / custom `LS-8` |

## Evidence

All URLs were accessed 2026-12-14. Quotes marked ✔ were re-checked by fetching the raw page and grepping it. The other quotes came from a summarizing fetch tool, are near-verbatim, and should be spot-checked before they are quoted publicly.

### Promptfoo

- `PF-1a`: https://www.promptfoo.dev/docs/configuration/reference/ says `evaluateOptions.repeat` is the "Number of times to run each test case. Defaults to 1". The `--repeat` flag is on https://www.promptfoo.dev/docs/usage/command-line/
- `PF-1b`: https://www.promptfoo.dev/docs/guides/evaluate-llm-temperature/ ✔ says "the summary includes a Wilson 95% confidence interval". This is a CI on one configuration's pass rate, not on the difference between two versions. The comparison view on https://www.promptfoo.dev/docs/usage/web-ui/ is a descriptive diff. **In flight:** a `promptfoo compare` CLI is an open, unmerged PR (https://github.com/promptfoo/promptfoo/pull/12049); its described output is descriptive stats, not a CI.
- `PF-2`: https://www.promptfoo.dev/docs/usage/command-line/ documents `PROMPTFOO_PASS_RATE_THRESHOLD`, "Set a minimum pass rate threshold (as a percentage)". https://www.promptfoo.dev/docs/integrations/ci-cd/ shows the example "Quality gate failed: Pass rate … < 95%".
- `PF-3`: https://www.promptfoo.dev/docs/guides/llm-as-a-judge/ says "Inspect the exported JSON to compare human labels against judge results" (a user-written jq script) and "Refine rubric wording until agreement is >90%". No kappa or correlation is reported. Human pass/fail ratings exist in the web UI (https://www.promptfoo.dev/docs/usage/web-ui/).
- `PF-4`: https://www.promptfoo.dev/docs/red-team/plugins/ ✔ lists `indirect-prompt-injection`, `data-exfil` ("exfiltrate sensitive data via indirect prompt injection in web content"), `prompt-extraction`, `rag-document-exfiltration`, `pii:*` and `ssrf`. CI: https://www.promptfoo.dev/docs/integrations/ci-cd/ shows red teaming "on a schedule". The red-team step on https://www.promptfoo.dev/docs/integrations/github-action/ posts to the PR but ends in `|| true`, so it is non-blocking. No documented per-change blocking gate was found. https://www.promptfoo.dev/docs/red-team/ci-cd/ returned 404.
- `PF-5`: https://www.promptfoo.dev/docs/configuration/caching/ describes a disk cache at `~/.promptfoo/cache`; entries live until the "TTL expires (default: 14 days)". The GitHub Action caches "LLM requests and outputs … to save cost". The docs do not describe a committed, durable record/replay fixture.
- `PF-6`: https://www.promptfoo.dev/docs/integrations/github-action/ says "The results of this step are automatically posted to the pull request." No dedicated status check is documented; blocking relies on the job's exit code.
- `PF-7`: https://www.promptfoo.dev/docs/usage/self-hosting/ says "Use the Promptfoo Docker image to host a server". The same page lists limits: "No multi-team support or role-based access control", no built-in auth, SQLite. On-prem deployment is a paid tier on https://www.promptfoo.dev/pricing/
- `PF-8`: https://github.com/promptfoo/promptfoo/blob/main/LICENSE is MIT. The README states "Promptfoo is now part of OpenAI" and that it "remains open source and MIT licensed". https://www.promptfoo.dev/pricing/ lists Community "Free Forever" (red teaming 10k probes/month) and Enterprise / On-Premise as custom pricing.

### Braintrust

The docs moved: `braintrust.dev/docs` now redirects to `docs.braintrust.dev`.

- `BT-1a`: https://docs.braintrust.dev/evaluate/advanced-evaluations.md says "Run each input multiple times to measure variance and get more robust scores" (`trialCount`).
- `BT-1b`: https://docs.braintrust.dev/evaluate/compare-experiments.md says "Braintrust matches test cases across experiments using the `input` field by default". It shows a per-row score delta with green/red highlighting. The page has no CI, significance test, p-value or standard error.
- `BT-2`: https://docs.braintrust.dev/evaluate/run-in-ci.md ✔ says "Set `fail_on_regression: true` to fail the step when `bt eval` reports any score regressions against a baseline experiment". https://github.com/braintrustdata/eval-action README: "allows up to five score regressions, and fails if Accuracy drops more than 5 percentage points".
- `BT-3`: https://docs.braintrust.dev/evaluate/llm-as-a-judge.md says "Compare candidates on how well they agree with human judgments across the criteria in your rubric". Neither that page nor https://docs.braintrust.dev/evaluate/test-evaluators.md names a reported metric. Human review exists: https://docs.braintrust.dev/annotate/human-review/index.md "validate automated scores". (Excluded on purpose: braintrust.dev /articles pages that discuss kappa are vendor content, not product docs.)
- `BT-4`: Only a recipe was found, https://docs.braintrust.dev/cookbook/recipes/PromptInjectionDetector.md: "how to build an AI system to classify prompt injection attempts". Searched the docs index for prompt injection, red team, exfiltration and security.
- `BT-5`: https://docs.braintrust.dev/deploy/gateway.md ✔ says "By default, cached results expire after 1 week" and "Cached results are scoped to an individual user".
- `BT-6`: https://github.com/braintrustdata/eval-action says "post a live summary comment on the associated pull request". run-in-ci.md says "configure its status check as required in your repository's branch protection rules".
- `BT-7`: https://docs.braintrust.dev/admin/self-hosting.md says "Braintrust continues to host the control plane". https://docs.braintrust.dev/admin/deployment/index.md says "BYOC requires an Enterprise plan".
- `BT-8`: The SDK is Apache-2.0 (https://github.com/braintrustdata/braintrust-sdk); eval-action and the proxy are MIT. No licence was found for the platform. https://www.braintrust.dev/pricing lists Starter $0/month, Pro $249/month, Enterprise custom. Usage charges are on https://docs.braintrust.dev/plans-and-limits.md

### Langfuse

- `LF-1a`: https://langfuse.com/docs/evaluation/experiments/data-model ✔ says "Langfuse currently assumes that experiments do not contain repetitions: each dataset item appears once per experiment … Repetition support is tracked in #5855".
- `LF-1b`: https://langfuse.com/docs/evaluation/experiments/compare-experiments says "Review score, cost, and latency differences to identify tradeoffs". No CI or significance test appears on this page or on the CI/CD and SDK experiment pages.
- `LF-2`: https://langfuse.com/docs/evaluation/experiments/experiments-ci-cd says "Raise `RegressionError` when a score violates your threshold" (example `THRESHOLD = 0.95`).
- `LF-3`: https://langfuse.com/docs/evaluation/evaluation-methods/score-analytics ✔ lists "Agreement metrics (Cohen's Kappa, F1, Overall Agreement for categorical/boolean)" and correlation (Pearson, Spearman), computed between any two scores, e.g. a human score and an LLM-judge score. https://langfuse.com/docs/evaluation/evaluation-methods/annotation-queues says "calibrate the judge against your reviewers' labels". **Unverified:** whether it warns or blocks when agreement is low, and whether agreement carries a CI.
- `LF-4`: https://langfuse.com/docs/security-and-guardrails covers runtime monitoring with third-party libraries (e.g. LLM Guard). No built-in test suite or CI run is described.
- `LF-5`: https://langfuse.com/faq/all/ai-gateway-known-limitations says "No retries, fallbacks, or caching." `dataset_version` pins test data, not model outputs.
- `LF-6`: https://langfuse.com/docs/evaluation/experiments/experiments-ci-cd says "the action posts or updates a pull request comment". https://github.com/langfuse/experiment-action has `should_fail_on_regression`, which defaults to true.
- `LF-7`: https://langfuse.com/pricing-self-host says "Self-host all core Langfuse features for free without any limitations."
- `LF-8`: https://github.com/langfuse/langfuse/blob/main/LICENSE: MIT Expat except the `ee/` folders. The `ee/LICENSE` terms are **unverified** (not fetched). https://langfuse.com/pricing lists Hobby free, Core $29/mo, Pro $199/mo, Enterprise $2,499/mo, plus usage units.

### LangSmith

- `LS-1a`: https://docs.langchain.com/langsmith/repetition documents the `num_repetitions` parameter. The UI shows "the standard deviation across repetitions".
- `LS-1b`: https://docs.langchain.com/langsmith/compare-experiment-results highlights runs that "regressed … against your source experiment". https://docs.langchain.com/langsmith/langsmith-cli says `experiment compare` reports deltas. A search for "confidence interval" / "statistical significance" found nothing.
- `LS-2`: https://docs.langchain.com/langsmith/read-local-experiment-results says the example "exits with a non-zero status code if the accuracy falls below 85%". The official example repo https://github.com/langchain-ai/cicd-pipeline-example compares a plain average to a threshold.
- `LS-3`: https://docs.langchain.com/langsmith/improve-judge-evaluator-feedback ✔ says "The alignment score is the percentage of examples where the evaluator's judgment matches that of the human expert". Shown per evaluator. No chance-corrected metric (kappa) was found.
- `LS-4`: https://docs.langchain.com/langsmith/engine-red-teaming ✔ says "Red Teaming is in private beta. It is available only on LangSmith Cloud". Its issue classes include "Indirect Injection" and "Data Exposure". It is started from a UI button; no CI, PR or schedule trigger is documented.
- `LS-5`: https://docs.langchain.com/langsmith/pytest ✔ uses `LANGSMITH_TEST_CACHE=tests/cassettes`: "All requests will be cached to tests/cassettes … If you check this in to your repository, your CI will be able to use the cache as well." No caching section was found on https://docs.langchain.com/langsmith/vitest-jest, so the TypeScript side is **unverified**.
- `LS-6`: No built-in integration is documented. The official example repo's workflow posts a PR comment (`github.rest.issues.createComment`); see https://docs.langchain.com/langsmith/cicd-pipeline-example
- `LS-7`: https://docs.langchain.com/langsmith/self-hosted says "Self-hosted LangSmith is an add-on to the Enterprise plan".
- `LS-8`: https://www.langchain.com/pricing lists Developer $0/seat, Plus $39/seat, Enterprise custom. The SDK (https://github.com/langchain-ai/langsmith-sdk) is MIT; no open-source licence was found for the platform. **Unverified:** whether the SDK repo shows an "archived" status (the fetch result was ambiguous).

## Sources

| Tool       | Official docs URL                                                         | Date checked |
| ---------- | ------------------------------------------------------------------------- | ------------ |
| Promptfoo  | https://www.promptfoo.dev/docs/ , https://github.com/promptfoo/promptfoo  | 2026-12-14   |
| Braintrust | https://docs.braintrust.dev/ , https://www.braintrust.dev/pricing         | 2026-12-14   |
| Langfuse   | https://langfuse.com/docs , https://github.com/langfuse/langfuse          | 2026-12-14   |
| LangSmith  | https://docs.langchain.com/langsmith/ , https://www.langchain.com/pricing | 2026-12-14   |

## What the matrix does to the differentiators (§4)

Nobody on this list documents the **full** combination: N repeats plus a paired CI on the difference, used as the PR gate. But each individual differentiator is weaker than §4 currently implies.

| §4 differentiator     | Effect       | Why (cell IDs)                                                                                                                                                                                                                                                                   |
| --------------------- | ------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1. Noise-aware gating | Narrowed     | Repeats are common (`PF-1a`, `BT-1a`, `LS-1a`), Promptfoo reports a Wilson CI (`PF-1b`), and LangSmith shows std dev (`LS-1a`). What is still undocumented everywhere: a CI on the **paired difference** and **gating** on it (`*-1b`, `*-2`). Promptfoo PR #12049 is in flight. |
| 2. Judge calibration  | **Weakened** | Langfuse already reports Cohen's kappa / Pearson / F1 between human and judge scores (`LF-3`). LangSmith reports % alignment per evaluator (`LS-3`). "We report kappa" is not a differentiator.                                                                                  |
| 3. Security as tests  | **Weakened** | Promptfoo ships built-in injection and exfiltration plugins and can post red-team results to PRs (`PF-4`). LangSmith has injection / data-exposure red teaming (`LS-4`, beta). What remains undocumented: a **blocking per-PR security regression gate** vs a baseline.          |
| 4. Record/replay      | **Weakened** | LangSmith's pytest integration documents committed cassettes for CI (`LS-5`). Promptfoo and Braintrust have TTL caches (`PF-5`, `BT-5`). Only the TypeScript and "deterministic / byte-identical" angles are undocumented elsewhere (and LangSmith Vitest is unverified).        |

### Proposed revisions to §4 (owner to accept or reject)

1. **Noise-aware gating: keep, but make it specific.** Proposed wording: _"Run baseline and candidate N times on the same cases; compute a paired, per-case bootstrap CI on the score difference; the PR check fails only when the CI's bound crosses a declared tolerance. Report 'inconclusive, run more trials' as a third state."_ The claim is "a CI on the paired difference, used as the gate", not "repeated runs". Re-check Promptfoo PR #12049 before the final write-up.
2. **Judge calibration: reframe from reporting to enforcement.** Drop "reports Cohen's kappa" as a selling point (Langfuse does). Proposed: _"Each rubric needs a minimum human-labelled calibration set; kappa is reported with a CI; a rubric whose agreement is below threshold cannot be used to gate a PR, and the check says why."_ Whether Langfuse warns or blocks on low agreement is **unverified**; verify that before claiming it.
3. **Security regressions: narrow to gating, and consider interoperating rather than competing.** Do not claim built-in injection / exfiltration suites as novel (Promptfoo has them). Proposed: _"Security cases (attack-success rate on injection / exfiltration suites) go through the same baseline-vs-candidate, noise-aware gate as quality, and block the PR by default."_ Option: import Promptfoo-style plugin outputs instead of writing a large attack library.
4. **Record/replay: demote from differentiator to engineering property.** LangSmith documents committed cassettes (pytest). Keep it as an M3 quality bar (CLAUDE.md already requires it), not a market claim. If a claim is wanted, it must be narrow: _"Replay is byte-identical and asserted in CI; a cache miss in CI fails loudly instead of calling a live model."_ That is not documented by the four tools, but it is also only a modest claim.

Net: the defensible story is **one** sharp differentiator (statistical paired gating) applied uniformly to quality, judge-scored rubrics (gated on calibration), and security suites. It is not four independent novelties.

## Known gaps in this review

- Several quotes came through a summarizing fetch tool. The decisive ones are marked ✔; spot-check the rest before publishing.
- Not fetched: Langfuse `ee/LICENSE`, Langfuse's judge-calibration guide, LangSmith's prebuilt-evaluators and few-shot evaluator pages (search snippets only).
- Promptfoo's red-team CI page (`/docs/red-team/ci-cd/`) returned 404.
- Pricing figures change often. Re-check them before any external use.
