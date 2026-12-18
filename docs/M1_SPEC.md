# Milestone 1 — Domain Model, Migrations and Query Plans (r7, M1b-2b)

Status: **planning only**. Nothing in this file has been installed, generated or run against a database. Every number in this document is a **proposed design parameter or a fixed budget**, not a result. Results will go in `docs/results/` (CLAUDE.md rule 5).

Revision history:

- r2 (2026-12-14): scope cut to tables through M3; RLS in M1.
- r3 (2026-12-14): decisions on OQ7, OQ8, OQ10, OQ11 folded in; run pinning designed (§3.3); every former "(verify)" item checked against official sources (§13, details in `docs/results/m1-spec-verification-2026-12-14.md`); OQ3, 5, 6, 13, 14 deferred to named milestones.
- r4 (2026-12-14, at M1a approval): §6 privilege matrix is column-level `UPDATE` on every table that has any `UPDATE` (no table-level `UPDATE`); §3.3 computes `planned_attempts` and `suite_hash` **before** inserting the run row (the r3 text wrote them afterwards, which the §6 grants forbid); the app role name is fixed to `driftguard_app` and `APP_DB_USER` is removed; the owner role is `driftguard_owner` (`NOSUPERUSER BYPASSRLS`) in tests and CI, with the dev/test difference written down in §6; the jsonb size limit is set to 1 MiB (§2.6).
- r5 (2026-12-15, M1b-1): §6 adds the rule that nothing slow runs inside a `withTenant` callback (ADR 0009); §8.2 names two further owner-role exceptions (the RP1 fault trigger and the FORCE behavioural test); §3.3 derives the attempt-insert chunk size from the PostgreSQL bind-parameter limit and caps a run at 100,000 planned attempts (provisional); `exactOptionalPropertyTypes` is enabled repo-wide (ADR 0002); §14 records what M1b-1 implemented.
- r6 (2026-12-15, M1b-2a): §2.6 separates the policy limit (1 MiB of canonical JSON, checked at the boundary) from the database backstop (1.5 MiB of `jsonb::text`, migration 0003, because `jsonb::text` adds separator spaces and prints numbers in full, so the r4 CHECK refused values the boundary accepted); the boundary measures both; NUL and lone surrogates are rejected at the Zod boundary because they cannot round-trip through PostgreSQL (§8.3, ADR 0012); §3.3.4 specifies the run state machine and the exact completion invariant (`runs.transition`, compare-and-set); the RP7 field is `sameSuite` (it was `fullyPaired`); OQ15 (errored-attempt policy in verdicts, M5) is added; §14 records M1b-2a.
- r7 (2026-12-16, M1b-2b): the benchmark ran at tier M (5,110,000 results) on a disposable Testcontainers Postgres 17, not the compose service (§9.3 said compose); the §9.2 budgets are unchanged and all five pass warm with `results_attempt_idx`; §5 gains that index (migration 0004, ADR 0013), because Q4, Q4t and Q5 miss 300 ms without it and the §5 FK-index policy required it; the 100,000 planned-attempt cap is kept (ADR 0013); Q1 does not use `runs_list_idx` at tier M (plan finding, budget still passes); experiments E1, E3, E5, E6 stay OPEN. Raw output: `docs/results/m1b2b-bench.txt`; predictions: `docs/results/m1b2b-hypotheses.md`.

Companion: `PROJECT_PLAN.md` §4 (core claim). Competitor evidence: `docs/competitor-matrix.md`.

## 0. Scope

**In M1:** a `packages/db` package with the Drizzle schema and committed SQL migrations for **nine tables** (`orgs`, `projects`, `datasets`, `cases`, `agents`, `agent_versions`, `runs`, `run_attempts`, `results`); row-level security and column-level privileges on all of them; a tenant-scoped repository layer; a bootstrap script for database roles; Docker-backed integration tests that connect as a non-owner, non-superuser role; a Docker-free `pnpm test:unit`; and measured `EXPLAIN (ANALYZE, BUFFERS)` output against fixed latency budgets. Updates `.env.example` (placeholders only), the `Commands` section of `CLAUDE.md` (adds `test:unit`; for your approval) and records ADRs.

**Not in M1:** HTTP routes, auth tables and Better Auth wiring (M2), BullMQ and the LLM provider/recording store (M3), and the tables `rubrics`, `judge_versions`, `human_labels`, `judge_calibrations` (M4) and `comparisons`, `verdicts`, `verdict_items` (M5). Their design stays in §3.B; their migrations arrive with their milestones.

Gate (from the plan): migrations + integration tests incl. cross-tenant access, same-project rule, run pinning and pooled-connection leak test; EXPLAIN results within the fixed budgets (§9).

## 1. How the schema supports the core claim

| Claim (PROJECT_PLAN §4)                             | Schema feature                                                                                                                                                | Test that proves it                                                               | When |
| --------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ---- |
| Unit of analysis is the case; repeats nested inside | `run_attempts` unique on `(run, case, repeat_index)`; the only stats-facing read is the per-case aggregate (Q4), which returns one row per case               | Hand-computed fixture: per-case means and `n_repeats` match; no attempt-level API | M1   |
| Paired by case, guaranteed                          | Cases are immutable revisions; a run pins its exact revisions (§3.3); `suite_hash` binds ids **and** content; Q5 pairs on `case_id` and counts unpaired cases | Run-pinning tests (§8); changed-revision fixture lands in "unpaired"              | M1   |
| Statistical vs hard gates separate                  | `cases.gate_mode` is a separate column from `cases.tags`; hard cases excluded from Q4                                                                         | Mode/tag independence test (§8)                                                   | M1   |
| Record/replay and baseline caching                  | `runs.mode`, `runs.suite_hash`, reuse index (Q2)                                                                                                              | Q2 returns the intended baseline                                                  | M1   |
| Three outcomes + power guidance                     | `verdicts`, `verdict_items` (§3.B)                                                                                                                            | Constraint tests and round-trips                                                  | M5   |
| Judge calibration with holdout and CI               | `human_labels.split`, `judge_calibrations` (§3.B)                                                                                                             | Same case never in both splits; calibration row requires CI                       | M4   |

Statistical rule the data model must not break: **an analysis never sees attempt-level rows as independent observations.** The repository exposes `CaseScore { caseId, mean, nRepeats }` to the stats layer (M5) and nothing finer-grained.

## 2. Conventions

1. **Tenant key.** `orgs.id` is the tenant. Every other table has `org_id uuid NOT NULL` and a **composite primary key `(org_id, id)`**.
2. **Composite foreign keys.** Every reference is `(org_id, parent_id) → parent(org_id, id)`, so a row can never point at another tenant's row, whatever the application code does. Written `⟶ parent` below. `ON DELETE RESTRICT` everywhere (D5).
3. **IDs.** `uuid`, **UUIDv7 generated in the application**. Postgres 17 has no `uuidv7()`; it first appears in Postgres 18 (V1). The `uuid` npm package ships v7 (V25). No DB default, so the repository supplies ids (this also lets retried requests reuse an id).
4. **Enumerations** are `text` + `CHECK (col IN (...))`, mirrored by a TypeScript union and a Zod enum (D6).
5. **Timestamps** are `timestamptz`; `created_at` defaults to `now()` (DB clock). Money is `numeric(12,6)`, never float.
6. **jsonb columns** have a Zod schema in `packages/core`, validated at the repository boundary, and typed via Drizzle `$type<>`. Untrusted content (`cases.input`, `run_attempts.output`, `results.details`) has two size limits (r6) and is never interpolated into SQL or logs. **Policy:** at most **1 MiB = 1,048,576 bytes of canonical (compact) JSON**, checked at the repository boundary (`boundedJsonSchema`). **Backstop:** `CHECK (octet_length(col::text) <= 1572864)` (1.5 MiB of `jsonb::text`, migration 0003). r4 set the CHECK to 1 MiB of `jsonb::text`, which refused valid input: `jsonb::text` has a space after every `,` and `:` (up to 1.5× the compact size) and prints numbers in full, without an exponent (`1e300` is 6 compact bytes and 301 text bytes; any double expands at most about 54×). The boundary therefore also computes the text form (`jsonbTextBytes` in `packages/core`, parity-tested against PostgreSQL) and rejects a value over 1.5 MiB as a `ValidationError`, so the CHECK is only reached by a writer that bypasses the repositories. Trade-off: a number-heavy payload has a smaller effective limit (5,190 copies of `1e300`). Rejected: `CHECK (pg_column_size(col) <= N)`, which is O(1) and bounded (at most 6× the compact size) but not deterministic: the same value measures 6,291,452 bytes as a fresh write, 117,741 stored with pglz and 98,455 with lz4, so `INSERT … SELECT` from a compressed row and `VALIDATE CONSTRAINT` judge a different size (probe 3, `docs/results/m1b2a-probes.txt`; ADR 0005).
7. **Immutability is enforced by privileges where it matters for pairing** (D8, §6): the app role cannot `UPDATE` content columns of `cases`, `agent_versions` or the manifest columns of `runs`/`run_attempts`, and cannot `DELETE` anything. Status-transition rules (for example, "a completed run accepts no further changes") remain in the repository plus tests.
8. **Hash fields** (`content_hash`, `config_hash`, `suite_hash`) are SHA-256 hex of a canonical JSON form (sorted keys, no insignificant whitespace). One shared `canonicalJson()` in `packages/core`, unit-tested.
9. **Users are opaque.** `created_by` and similar columns are plain `text NULL`. M1 has **no foreign keys to Better Auth tables**; M2 decides how identities link.

## 3. Schema

Columns not listed are the conventions above. `⟶` is a composite FK to the named table.

### 3.A Implemented in M1 (nine tables)

```
orgs
  id uuid PK · slug text UNIQUE · name text · created_at
  -- the tenant root; no org_id column; its RLS policy matches id (see §6)

projects
  slug text · name text
  gate_policy jsonb NOT NULL       -- Zod, has schema_version; M1 content: {on_inconclusive: 'neutral'|'block'} default 'neutral'; more in M5
  archived_at timestamptz NULL
  UNIQUE (org_id, slug)

datasets
  project_id ⟶ projects · name text · description text NULL · archived_at NULL
  UNIQUE (org_id, project_id, name)

cases                              -- immutable revisions (privilege-enforced)
  dataset_id ⟶ datasets
  key text                         -- stable identity within a dataset
  revision int CHECK (>= 1)
  input jsonb NOT NULL · expected jsonb NULL
  checks jsonb NOT NULL DEFAULT '[]'      -- deterministic check specs
  gate_mode text NOT NULL DEFAULT 'statistical' CHECK IN ('statistical','hard')   -- HOW the case is gated
  tags text[] NOT NULL DEFAULT '{}'                                              -- WHAT the case is about (e.g. 'security'); free-form
  content_hash text NOT NULL       -- covers input, expected, checks, gate_mode, tags
  retired_at timestamptz NULL      -- the only updatable column; not part of content_hash
  UNIQUE (org_id, dataset_id, key, revision)

agents
  project_id ⟶ projects · name text · description text NULL
  UNIQUE (org_id, project_id, name)

agent_versions                     -- immutable (no UPDATE privilege at all)
  agent_id ⟶ agents · version int CHECK (>= 1)
  config jsonb NOT NULL            -- prompt, pinned model id, params, tool list (Zod)
  config_hash text NOT NULL · git_sha text NULL
  UNIQUE (org_id, agent_id, version)
  UNIQUE (org_id, agent_id, config_hash)   -- same config → same version

runs
  project_id ⟶ projects
  dataset_id ⟶ datasets
  agent_version_id ⟶ agent_versions
  mode text CHECK IN ('live','replay')
  repeats smallint CHECK (>= 1)
  suite_hash text NOT NULL         -- SHA-256 of sorted [case_id, content_hash] pairs; see §3.3
  planned_attempts int NOT NULL    -- = number of manifest cases × repeats
  engine_version text NOT NULL     -- platform/check-engine version that scored this run; see §3.3
  status text CHECK IN ('queued','running','completed','failed','canceled')
  trigger text CHECK IN ('manual','ci','schedule')
  git_sha text NULL · git_ref text NULL · pr_number int NULL
  created_by text NULL             -- opaque (convention 9)
  idempotency_key text NULL · request_hash text NULL
  error text NULL · started_at NULL · finished_at NULL
  UNIQUE (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL

run_attempts                       -- one agent invocation = (case × repeat); rows ARE the run manifest
  run_id ⟶ runs · case_id ⟶ cases
  repeat_index smallint CHECK (>= 0)
  status text CHECK IN ('queued','running','succeeded','errored','canceled')
  error_kind text NULL CHECK IN ('agent','infra')
  error_message text NULL
  tries smallint NOT NULL DEFAULT 0        -- infrastructure retries of THIS repeat
  output jsonb NULL
  resolved_model text NULL                 -- model id the provider says it used
  latency_ms int NULL · input_tokens int NULL · output_tokens int NULL
  cost_usd numeric(12,6) NULL
  started_at NULL · finished_at NULL
  UNIQUE (org_id, run_id, case_id, repeat_index)

results                            -- one score per (attempt × deterministic check) through M3; INSERT-only
  attempt_id ⟶ run_attempts
  scorer_kind text NOT NULL DEFAULT 'check' CHECK IN ('check')   -- M4 widens to include 'rubric'
  check_name text NOT NULL                                       -- M4 relaxes to nullable, with a coupling CHECK
  status text CHECK IN ('ok','error')
  score double precision NULL CHECK (score BETWEEN 0 AND 1)
  passed boolean NULL
  details jsonb NULL               -- e.g. which assertion failed; untrusted text
  CHECK ((status='ok') = (score IS NOT NULL))
  UNIQUE (org_id, attempt_id, check_name) WHERE scorer_kind='check'
```

The M4 migration for `results` is expected to be cheap: add nullable `judge_version_id`, `label`, judge cost/model columns; `DROP NOT NULL` on `check_name`; swap the `scorer_kind` CHECK (`NOT VALID`, then `VALIDATE`, V14); add a second partial UNIQUE index. No existing index is rebuilt (D16). Postgres documents a table scan for `SET NOT NULL` but does not state the cost of `DROP NOT NULL` (V15), so lock time and duration are measured when that migration is written.

#### `gate_mode` and `tags` are separate fields (OQ7)

`gate_mode` decides **how** a case is gated: `statistical` (tolerance-based, goes into Q4) or `hard` (zero tolerance, excluded from Q4). `tags` say **what** a case is about (for example `security`) and are free-form. Neither is derived from the other, so a large `security`-tagged suite can be one statistical metric, while a few critical `security`-tagged cases are `hard`. In M5 a metric is defined as a check plus a case selector (all statistical cases, or those with a given tag); hard cases are evaluated separately by `gate_mode`, regardless of tag. Both fields are part of `content_hash`, so flipping a case's mode or tags creates a new revision and changes `suite_hash` (the change is visible in pairing). No GIN index on `tags` unless the tag-filtered Q4 variant misses its budget (§9).

### 3.B Design only — arrives in the M4/M5 migrations

Kept here so M1 decisions (keys, tenancy, `results` shape) are made with the whole graph in view. **Not created in M1.** Subject to change when their milestones start.

```
rubrics (M4)                       -- what humans label; immutable revisions
  project_id ⟶ projects · key text · revision int CHECK (>= 1)
  criteria jsonb · scale jsonb {kind:'binary'|'ordinal', levels:n} · content_hash text
  UNIQUE (org_id, project_id, key, revision)

judge_versions (M4)                -- immutable; the LLM judge
  rubric_id ⟶ rubrics · version int
  prompt text · judge_model text · params jsonb · config_hash text
  UNIQUE (org_id, rubric_id, version)

human_labels (M4)
  rubric_id ⟶ rubrics · attempt_id ⟶ run_attempts
  labeler text NOT NULL (opaque) · value smallint
  split text CHECK IN ('calibration','holdout')
  UNIQUE (org_id, rubric_id, attempt_id, labeler)

judge_calibrations (M4)
  judge_version_id ⟶ judge_versions · split · pair_kind ('judge_vs_human','human_vs_human')
  metric ('cohen_kappa','weighted_kappa') · n_cases · n_attempts · n_labelers
  kappa · ci_low · ci_high · ci_level · ci_method · n_boot · seed
  observed_agreement · confusion jsonb · label_set_hash · computed_at
  CHECK (ci_low <= kappa AND kappa <= ci_high)   -- kappa never stored without its CI

comparisons (M5)                   -- statistics only; no pass/fail
  project_id ⟶ projects · baseline_run_id ⟶ runs · candidate_run_id ⟶ runs
  scorer (check_name | judge_version_id) · case selector (all | tag) · method · method_params jsonb
  n_paired · n_baseline_only · n_candidate_only · n_agent_errors_base · n_agent_errors_cand
  estimate · ci_low · ci_high · ci_level · sd_diff · status · idempotency_key

verdicts (M5)                      -- one overall gate decision
  project_id ⟶ projects · candidate_run_id ⟶ runs · baseline_run_id ⟶ runs NULL
  outcome CHECK IN ('pass','fail','inconclusive') · policy_snapshot jsonb · policy_hash · evaluated_at

verdict_items (M5)                 -- one per statistical metric, one per hard-gate group
  verdict_id ⟶ verdicts · item_kind CHECK IN ('statistical','hard') · comparison_id ⟶ comparisons NULL
  outcome · reason_code · tolerance · mde · n_needed · power jsonb · reason jsonb
  CHECK ((item_kind='statistical') = (comparison_id IS NOT NULL))
```

### 3.1 Gate policy (`projects.gate_policy`, later snapshotted in `verdicts.policy_snapshot`)

Zod-validated, with `schema_version`. **M1 stores and validates only `on_inconclusive`: `'neutral'` (default) or `'block'`.** M5 adds per-metric `{scorer, case selector, tolerance, ci_level, power_target}`, `min_paired_cases`, and the required judge-calibration threshold. **A tolerance has no default** (OQ5, deferred to M5).

### 3.2 Verdict semantics the M5 schema must store (design only)

For one statistical metric with tolerance δ ≥ 0 and the CI `[lo, hi]` of the paired difference (candidate − baseline):

| Outcome        | Condition                                                 | `reason_code`               |
| -------------- | --------------------------------------------------------- | --------------------------- |
| `fail`         | `hi < −δ` (regression larger than δ shown)                | `ci_below_tolerance`        |
| `pass`         | `lo > −δ` (regression beyond δ ruled out)                 | `ci_within_tolerance`       |
| `inconclusive` | CI straddles `−δ`                                         | `ci_straddles_tolerance`    |
| `inconclusive` | fewer paired cases than `min_paired_cases`                | `insufficient_paired_cases` |
| `inconclusive` | baseline and candidate `engine_version` differ (see §3.3) | `engine_mismatch`           |
| `inconclusive` | judge lacks a passing holdout calibration                 | `judge_not_calibrated`      |
| `fail`         | hard case had any failing attempt                         | `hard_case_failed`          |

Overall verdict = worst item: `fail` > `inconclusive` > `pass`. `pass` requires **evidence of non-inferiority**, so small suites return `inconclusive`; that is intended, and is why power guidance is part of the claim. `mde` and `n_needed` come from the observed SD of per-case paired differences and `n_paired` (normal approximation, to be validated by the M5 simulation); `power` jsonb keeps the inputs and, where repeats allow, within-case and between-case variance components, so the guidance can say whether **more cases or more repeats** would help. The SD is itself estimated from the same data and is noisy for small `n_paired`. M5 finalises all of this in an ADR.

### 3.3 How a run pins an immutable case set (paired-comparison guarantee)

**Before r3 the design only partly guaranteed it.** What existed: cases are immutable revision rows and attempts reference a specific `case_id`. Gaps found:

1. Immutability was app-level only, so a direct `UPDATE` could change what an existing `case_id` means.
2. `suite_hash` covered ids only, so (1) could not be detected.
3. Atomic creation of the manifest, and "no attempts are added later", were not specified.
4. Nothing recorded which version of the check engine scored a run, so identical cases could score differently if a check's implementation changed between a cached baseline and a new candidate.

**Design (r3):**

1. **Pin at creation, atomically.** `createRun` is one transaction: resolve the case set (latest non-retired revision per key via Q6, or an explicit list of case ids) → compute `planned_attempts` and `suite_hash` from the resolved case set and `repeats` (both are `NOT NULL` and immutable under the §6 grants, so they are written by the `INSERT` and never updated) → insert the run → bulk-insert every `run_attempts` row (`case_id × repeat_index`) → commit. Either the whole manifest exists or no run does. The set of `run_attempts` rows **is** the manifest. The attempt rows are inserted in chunks of `floor(65,535 × 0.5 ÷ 6) = 5,461` rows: PostgreSQL's wire protocol carries the bind-parameter count as a 16-bit integer (65,535 maximum; a test pins this on Postgres 17 with node-postgres), the insert binds six columns per row, and half the limit is kept as margin. One run is capped at 100,000 planned attempts and 1,000 repeats; both are provisional and tunable (ADR 0005).
2. **Immutable by privilege.** The app role has no `UPDATE` on `agent_versions`; on `cases` only `UPDATE (retired_at)`; on `runs` only the status columns; on `run_attempts` not `run_id`, `case_id` or `repeat_index`; no `DELETE` anywhere (§6, V11). A `case_id` therefore always means the content it had at creation.
3. **Content-bound `suite_hash`.** SHA-256 of the canonical JSON of the sorted `[case_id, content_hash]` pairs in the manifest. Repeats, `retired_at`, mode and agent version are deliberately excluded, so baseline and candidate may differ in repeat count. It is recomputable from the stored rows; `db:audit` recomputes it from `run_attempts ⋈ cases` and compares, which also catches tampering with a case's content that the privileges did not prevent (for example by the owner role).
4. **Sealed manifest and run state machine (r6).** The repository has no insert path for attempts after creation. Invariant: `count(distinct case_id) × repeats = planned_attempts = count(run_attempts)`, checked on the `queued → running` transition, at completion and in `db:audit`. `runs.transition(runId, to, {error?})` is the only status writer: it reads the run (`NotFoundError`), checks legality (`IllegalTransitionError`), checks the invariants (`ManifestInvariantError`, reasons `manifest_count`, `manifest_shape`, `attempts_not_terminal`), then applies a compare-and-set `UPDATE … WHERE status = $from RETURNING`; zero rows means another transaction moved the run first (`IllegalTransitionError` with `concurrent = true`). Legal: `queued → running | canceled`, `running → completed | failed | canceled`; everything else, including a transition to the state the run is already in, is illegal. **Completion invariant, exactly:** `completed` is refused while the manifest is not sealed (count or shape) or while **any attempt is queued or running**; succeeded, errored and canceled attempts may be mixed. `failed` and `canceled` are never blocked by an invariant. `started_at` is set on `running` and `finished_at` on a terminal state, with the database clock; `error` (1–10,000 clean characters) is accepted only with `failed` or `canceled`. The invariant read and the status write are separate statements, so a concurrent attempt write can slip between them (ADR 0004 addendum).
5. **`runs.engine_version`** records the platform/check-engine version (release or git SHA) that executed and scored the run.
6. **Pairing contract (consumed by M5).** Two runs are **fully paired** iff their `suite_hash` is equal: same case revisions, same content. That is the guarantee. If the hashes differ, pairing uses the intersection of `case_id` and records `n_paired`, `n_baseline_only`, `n_candidate_only`; the policy's `min_paired_cases` and the coverage are reported. Runs must also share `dataset_id`; a differing `engine_version` yields `inconclusive` (`engine_mismatch`) rather than a silent comparison.

**What this does not do:** any case edit changes `suite_hash`, so Q2 will not return a cached baseline for the edited suite; topping up a baseline with only the changed cases is a possible M5 optimisation, not designed here. Completed runs' status columns remain updatable by privilege (a repository rule forbids it); the audit catches count mismatches but not a changed `output`. That residual risk is accepted (D8).

**Rejected alternative (D19):** a `dataset_versions` snapshot table plus a join table, with each run holding one `dataset_version_id`. It gives a single-FK pin and a human label ("v12"), but it copies the membership list for every snapshot, adds a table and a join to the hot paths, and still needs the same privilege-based immutability and a content hash to be trustworthy. The only extra thing it provides is a name. A thin label table that points at a `suite_hash` can be added later if users want names, without copying membership.

## 4. Non-obvious decisions and rejected alternatives

Decisions marked _(M4/M5)_ concern tables that are design-only in M1.

| #   | Decision                                                                                                                                                                                                         | Rejected alternative                                                       | Trade-off                                                                                                                                                                                                                                                                          |
| --- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| D1  | Composite PK `(org_id, id)` and composite FKs on every table                                                                                                                                                     | `PK(id)` + `UNIQUE(org_id, id)` + app-level tenant checks                  | Composite keys make cross-tenant references impossible in the DB and need one index instead of two on the biggest tables, but every key is 16 bytes wider and every lookup must supply `org_id` (we always have it).                                                               |
| D2  | `org` is the structural boundary; project consistency (run's dataset and agent in the same project, attempt's case in the run's dataset) is enforced in the repository, an audit query and tests (OQ8: org-only) | Put `project_id` in every composite key                                    | Full structural enforcement would widen keys/indexes on `run_attempts` and `results` for a lower-stakes risk (same-org data mixing, not a leak). Revisit only if projects get their own access control. ADR 0007 records this.                                                     |
| D3  | UUIDv7, app-generated                                                                                                                                                                                            | `uuid` v4 (`gen_random_uuid()`); `bigint identity`                         | v7 is time-ordered, so inserts into `results` stay index-local; v4 fragments B-trees. `bigint` is smaller but enumerable across tenants and the DB, not the client, owns ids (worse for idempotent retries).                                                                       |
| D4  | Cases are immutable **revision rows**; no `dataset_versions` table; the run manifest is the eagerly-created `run_attempts` bound by a content-bound `suite_hash`                                                 | `dataset_versions` snapshot + join table (see D19)                         | Snapshot tables give named suite versions but copy data and add joins. Hash equality answers "same suite?" cheaply. We lose a human-friendly suite label (can be added later).                                                                                                     |
| D5  | `ON DELETE RESTRICT`; archive with `archived_at`/`retired_at`; hard purge is a future job run by a privileged role                                                                                               | `ON DELETE CASCADE`                                                        | Cascades make one mistaken delete wipe eval history and can hold long locks on huge child tables. Cost: deleting a tenant needs an explicit purge routine (not in M1).                                                                                                             |
| D6  | `text` + `CHECK` for enums                                                                                                                                                                                       | Postgres `ENUM` types (`pgEnum`)                                           | `ENUM` values cannot be removed or renamed painlessly; a `CHECK` can be dropped and re-added (`NOT VALID` then `VALIDATE` on big tables, V14). Cost: slightly larger rows, constraint kept in sync with TS/Zod by a test.                                                          |
| D7  | _(M4)_ Split **rubric** (what humans label, stable) from **judge version** (prompt/model/params, iterated)                                                                                                       | One `rubrics` table where every prompt tweak is a new revision             | Labels belong to the rubric, so judge variants can be calibrated against one label set and re-scored without relabelling. Cost: one more table and join.                                                                                                                           |
| D8  | Immutability by **column-level privileges** on version tables and manifest columns; status-transition rules in the repository                                                                                    | `BEFORE UPDATE/DELETE` triggers; or repository-only immutability           | Privileges give a DB-level guarantee at zero per-row cost and no hidden behaviour (V11), but they cannot express "no change once `completed`", so that rule stays in the repository. Triggers would add per-row cost on the hot write path. Residual risk accepted (§3.3).         |
| D9  | _(M5)_ `comparisons` (statistics) and `verdicts`/`verdict_items` (decision) are separate                                                                                                                         | One table holding CI and outcome together                                  | A policy change (tolerance, `on_inconclusive`) can be re-evaluated against the same comparison and decision history stays auditable. Cost: two more tables and a join for the PR-check read path.                                                                                  |
| D10 | `gate_mode` is a column on the **case**, separate from `tags` (OQ7)                                                                                                                                              | Gate mode per check; or deriving hardness from a tag                       | Per-case keeps the unit of analysis clean (a case is entirely statistical or entirely hard) and keeps "what it is about" independent of "how it is gated". Per-check is more flexible but splits a case across two gate regimes; a case can be duplicated if both are needed.      |
| D11 | Latest case revision via `DISTINCT ON (key) … ORDER BY key, revision DESC` (Q6)                                                                                                                                  | `is_current boolean` maintained on write                                   | A flag needs an update to an "immutable" row and a second unique index; `DISTINCT ON` over an existing unique index costs a little at read time. EXPLAIN (Q6) verifies the cost.                                                                                                   |
| D12 | _(M4)_ Human-label split assigned **per case** by a deterministic hash of `(dataset_id, case key, salt)` at import; stored on each label                                                                         | Random split per label row; or a `label_splits` table                      | Repeats and revisions of one case share an input, so splitting per attempt leaks calibration data into holdout. A stored per-row value is cheap to query; the hash makes it reproducible. A table would enforce it structurally at the cost of another table and join.             |
| D13 | Retain every attempt and result, including errors; `results.status='error'` rather than missing rows; `error_kind` agent vs infra                                                                                | Delete or skip failed attempts                                             | Silently dropping errors biases a comparison toward the version that fails more often on hard cases (informative missingness). Cost: analysis code must handle errored rows explicitly (OQ6, deferred to M3).                                                                      |
| D14 | Idempotency via a nullable `idempotency_key` column with a unique index on `runs` (and later `comparisons`)                                                                                                      | A generic `idempotency_keys` table storing the response                    | A column makes dedupe atomic (`INSERT … ON CONFLICT DO NOTHING`) with no TTL job. A generic table covers every endpoint uniformly and can replay responses; defer to M7 when the API surface exists.                                                                               |
| D15 | Normalised `results → run_attempts` (no denormalised `run_id`/`case_id` on `results`)                                                                                                                            | Copy `run_id`, `case_id` onto `results` with a covering index              | Denormalising may avoid a join in Q4/Q5 but adds write cost and a consistency risk. Adopt only if Q4/Q5 miss their fixed p95 budget (§9), recorded in a dated note.                                                                                                                |
| D16 | `results` is built for check scorers only, shaped so the M4 judge migration is small                                                                                                                             | Create the full M4 `results` shape now (nullable judge columns)            | Building it now avoids a later migration but ships columns and constraints nothing exercises until M4, and bakes in guesses about judge output. Cost accepted: one migration in M4.                                                                                                |
| D17 | RLS enabled **and forced**; app and tests connect as a non-owner, non-superuser role; tenant set with transaction-local `set_config(..., true)`                                                                  | Session-level `SET`; or app-only tenant filtering                          | Transaction-local context cannot outlive its transaction on a pooled connection (V6) and works under transaction-mode poolers; session-level `SET` can leak to the next borrower. Cost: every query runs inside a transaction and every job must set a tenant.                     |
| D18 | Roles are created by an idempotent `db:bootstrap` script (and `ALTER DEFAULT PRIVILEGES`), not by compose init scripts or migrations                                                                             | Postgres `docker-entrypoint-initdb.d` script; `CREATE ROLE` in a migration | Init scripts run only on an empty data volume, so existing dev volumes silently drift; migrations need CREATEROLE and fail if the role is missing in managed databases. A script needs one extra command, shared by dev, CI and the test harness.                                  |
| D19 | Run pinning: atomic manifest + content-bound `suite_hash` + privilege-enforced immutability + `engine_version` (§3.3)                                                                                            | `dataset_versions` snapshot table + join table                             | See §3.3: the snapshot adds only a name, at the cost of copied membership and extra joins.                                                                                                                                                                                         |
| D20 | Pin the **stable** Drizzle line (`drizzle-orm` 0.45.x, `drizzle-kit` 0.31.x) and write `FORCE ROW LEVEL SECURITY`, `app_current_org()` and grants as custom SQL migrations                                       | The v1 release candidate (`1.0.0-rc.6`) that the current docs describe     | The docs site documents v1 (`pgTable.withRLS`), while the stable package has `.enableRLS()` (V17, V18); coding to the docs against the stable package would not compile. Stable has the features M1 needs (V19–V21). Cost: a later v1 migration; the RC may change before release. |

## 5. Indexes and the queries they serve

Primary keys and the UNIQUE constraints in §3.A provide most indexes. Added secondary indexes in M1 (every one must pass the keep-or-remove rule in §9, E1):

| Index (all lead with `org_id`)                                                                       | Serves                                            |
| ---------------------------------------------------------------------------------------------------- | ------------------------------------------------- |
| `runs (org_id, project_id, created_at DESC, id DESC)`                                                | Q1 keyset-paginated run list                      |
| `runs (org_id, project_id, agent_version_id, suite_hash, finished_at DESC) WHERE status='completed'` | Q2 find a reusable baseline run                   |
| `runs (org_id, project_id, pr_number, created_at DESC) WHERE pr_number IS NOT NULL`                  | Q9 runs for a PR                                  |
| `run_attempts (org_id, run_id, status)`                                                              | Q3 progress counts, Q7 errored attempts of a run  |
| `run_attempts (org_id, case_id, run_id)` _(provisional)_                                             | Q13 history of one case across runs (M6)          |
| `results (org_id, attempt_id)` _(added in M1b-2b, migration 0004, ADR 0013)_                         | Q4, Q4t, Q5, Q14, `results.listByAttempt`; the FK |

Indexes for the M4/M5 tables are specified when those migrations are written. Postgres does not index FK columns automatically, so the **FK index policy** is: an FK on a table expected to exceed ~1M rows (`run_attempts`, `results`) always has an index with the FK columns right after `org_id` (the PK/UNIQUE constraints already cover most). On smaller tables, parent deletes are blocked by RESTRICT and rare (and the app role has no `DELETE`), so unindexed FKs are tolerated; §9 E5 measures the parent-delete check cost to confirm.

### Query catalogue

IDs Q8, Q11 and Q12 belong to the deferred tables and are specified in M4/M5.

| Id  | Purpose                                                           | Shape                                                                                                                                                                            |
| --- | ----------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Q1  | List runs for a project, newest first                             | `WHERE org_id,project_id AND (created_at,id) < ($c,$i) ORDER BY created_at DESC, id DESC LIMIT 50`                                                                               |
| Q2  | Reusable baseline                                                 | `WHERE org_id,project_id,agent_version_id,suite_hash,status='completed',mode,repeats>=$n ORDER BY finished_at DESC LIMIT 1`                                                      |
| Q3  | Run progress                                                      | `SELECT status, count(*) FROM run_attempts WHERE org_id,run_id GROUP BY status`                                                                                                  |
| Q4  | **Per-case scores of one run and check** (stats input)            | attempts ⋈ results ⋈ cases `WHERE run_id, check_name, status='ok', gate_mode='statistical' GROUP BY case_id` → `avg(score)`, `count(*)`                                          |
| Q4t | Q4 restricted to a tag (a security suite as a statistical metric) | Q4 plus `AND tags @> ARRAY[$tag]`                                                                                                                                                |
| Q5  | **Paired inputs**                                                 | Q4 for baseline `FULL OUTER JOIN` Q4 for candidate `USING (case_id)`; NULL on a side = unpaired                                                                                  |
| Q6  | Latest revision of each case in a dataset                         | `SELECT DISTINCT ON (key) … ORDER BY key, revision DESC`, then filter `retired_at IS NULL`                                                                                       |
| Q7  | Errored attempts of a run (with `error_kind`)                     | `WHERE org_id,run_id,status='errored'`                                                                                                                                           |
| Q9  | Runs for a PR                                                     | `WHERE org_id,project_id,pr_number ORDER BY created_at DESC`                                                                                                                     |
| Q10 | Idempotent run creation                                           | `INSERT … ON CONFLICT (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING RETURNING id`, then `SELECT` if no row returned (write path; tested, not EXPLAINed) |
| Q13 | History of one case across runs                                   | `run_attempts WHERE org_id,case_id ORDER BY run_id`; provisional                                                                                                                 |
| Q14 | Hard-gate scan of one run                                         | attempts ⋈ results ⋈ cases `WHERE run_id, gate_mode='hard' AND (status='errored' OR passed = false OR results.status='error')`; consumed by M5/M8                                |

Errored attempts do not silently vanish from Q4: M5 decides how they enter the score (OQ6, decided in M3). M1 guarantees they are retained and counted.

## 6. Tenant isolation and privileges

Three layers, all in M1.

1. **Structural:** composite PK/FK (D1). Foreign-key checks run inside the database and bypass RLS (V3), and the composite key means a cross-tenant reference is rejected as a missing parent.
2. **Repository:** `packages/db` exports only `withTenant(orgId, fn)`, which hands `fn` a repository bound to that org. There is no exported raw client or schema for apps to use; an ESLint `no-restricted-imports` rule enforces that apps import repositories only. A second rule bans session-level `SET` and `set_config(..., false)` in source.
3. **Row-level security (D17):**
   - Every table has `ENABLE` and `FORCE ROW LEVEL SECURITY` and one policy `tenant_isolation` with `USING` and `WITH CHECK`: `org_id = app_current_org()`; on `orgs`, `id = app_current_org()`. With RLS on and no matching policy, access is denied by default (V5); owners and superusers bypass unless forced, and `BYPASSRLS` roles always bypass (V2). `TRUNCATE` is not subject to RLS (V4), so the app role never holds it.
   - `app_current_org()` is a `STABLE` SQL function returning `NULLIF(current_setting('app.org_id', true), '')::uuid`. `current_setting(..., true)` returns NULL when the setting does not exist (V7); whether a later read after a transaction-local set returns `''` instead is **not documented** (V8), so the `NULLIF` is kept (fail-closed either way) and test P1 pins the real behaviour. With no tenant set, queries return zero rows.
   - **`withTenant` opens a transaction and runs `SELECT set_config('app.org_id', $1, true)`.** With `is_local = true` the value applies only during the current transaction (V6), the same lifetime as `SET LOCAL`. It takes a bind parameter, which a literal `SET` cannot (V9, inferred from the `PREPARE` documentation).
   - **Roles.** An owner role runs migrations. The app role `driftguard_app` (**fixed name**, hard-coded in the grants, since committed SQL cannot read an environment variable) is `LOGIN NOSUPERUSER NOBYPASSRLS NOCREATEDB NOCREATEROLE` (V16), owns nothing and has no `CREATE` on the schema. **`DATABASE_URL` is the app role; the application and every repository/integration test use it.** The owner role (`DATABASE_MIGRATE_URL`) is used only to bootstrap, run migrations and in the named exceptions in §8.
   - **Owner role and `FORCE` (r4).** `FORCE ROW LEVEL SECURITY` subjects a non-superuser owner to the policies, so owner-role work that must see every tenant (tamper simulation, `db:audit`, E6) needs an owner that bypasses RLS. In tests and CI the owner is `driftguard_owner`: `NOSUPERUSER BYPASSRLS`, owner of the database, created by the test harness. This proves the migrations do not need superuser rights. **Dev/test difference:** in local dev (`docker compose`) the owner is the compose superuser (`POSTGRES_USER`), because the Postgres image creates only that role; it bypasses RLS as a superuser. A migration that works as `driftguard_owner` also works as a superuser, but not necessarily the other way round, so CI (which uses `driftguard_owner`) is the check that counts. In real deployments the owner is an infrastructure decision, and must be `BYPASSRLS` (or a superuser) for cross-tenant maintenance.
   - **Privilege matrix (app role)** — column-level `UPDATE` is supported (V11). `ALTER DEFAULT PRIVILEGES` grants only `SELECT, INSERT` on future tables (V12); everything else is an explicit grant in a migration (M1a's `0002` also repeats `SELECT, INSERT` explicitly, because default privileges are per database and per creating role), and a test compares the whole matrix to a committed snapshot, so any new grant is deliberate.

     | Table  | Privileges                      |
     | ------ | ------------------------------- |
     | `orgs` | `SELECT, INSERT, UPDATE (name)` |

| `projects` | `SELECT, INSERT, UPDATE (name, gate_policy, archived_at)` |
| `datasets` | `SELECT, INSERT, UPDATE (name, description, archived_at)` |
| `agents` | `SELECT, INSERT, UPDATE (name, description)` |
| `cases` | `SELECT, INSERT, UPDATE (retired_at)` |
| `agent_versions` | `SELECT, INSERT` |
| `runs` | `SELECT, INSERT, UPDATE (status, error, started_at, finished_at)` |
| `run_attempts` | `SELECT, INSERT, UPDATE (status, error_kind, error_message, tries, output, resolved_model, latency_ms, input_tokens, output_tokens, cost_usd, started_at, finished_at)` |
| `results` | `SELECT, INSERT` |
| all tables | no `DELETE`, no `TRUNCATE`, no `REFERENCES`, no `TRIGGER`; **no table-level `UPDATE` anywhere** (`id`, `org_id` and `slug` are never updatable, so a slug change needs a privileged path, not M1) |

- **Creating an org without a tenant yet:** ids are app-generated, so the caller picks the new org id, runs `withTenant(newId, …)` and inserts the `orgs` row; the policy's `WITH CHECK` allows exactly that. The existing PK and `slug` uniqueness reject collisions. M2 puts authentication in front of org creation. Resolving an org by slug needs a tenant-less lookup and is **not** supported for the app role in M1; M2 decides how.
- **No slow work inside a `withTenant` callback (r5, ADR 0009).** `withTenant` holds one pooled connection and one open transaction until its callback settles; the tenant is transaction-local (D17), so the transaction cannot be shorter than the callback. The callback must therefore do database work only, through the repositories it is given. **No LLM call, HTTP/network call, queue wait, sleep or other long-running work inside it.** Do that work outside, then open a new `withTenant` to write the outcome; retried writes are made safe by idempotency keys. Slow work inside holds a connection and any row locks for its whole duration, so a handful of slow callbacks exhausts the pool and stalls every tenant.
- Drizzle 0.45.4 has `.enableRLS()` and `pgPolicy()` (V18) but the docs mention no `FORCE`, so `FORCE ROW LEVEL SECURITY`, `app_current_org()` and the grants are hand-written in a custom migration (D20, V21).

## 7. Migration approach

- **Tooling:** `drizzle-kit generate` writes SQL files into `packages/db/drizzle/`, committed to git; `--custom` creates an empty file for hand-written SQL (V21). Review every generated SQL file by hand before committing. `drizzle-kit push` is never used outside a throwaway local DB.
- **Forward-only.** No down migrations (untested code paths that rot). Recovery is restore or a forward fix. After merge to `main`, a migration file is immutable.
- **M1 exception (proposed):** until M1 merges there is no deployed database, so `0000_*` may be regenerated while the schema is still moving. After merge, changes are new files.
- **Transactions:** Drizzle's migrator applies **all pending migrations in a single transaction** (V20). `CREATE INDEX CONCURRENTLY` cannot run inside a transaction (V13), so it can never be in a Drizzle-applied file. Indexes created in M1 are on empty tables, so they are ordinary `CREATE INDEX`. A later concurrent index build on a populated table is a separate, hand-run step recorded in an ADR at that time.
- **Large-table changes later** follow expand → backfill → contract across separate migrations; `CHECK` constraints on big tables use `NOT VALID` then `VALIDATE CONSTRAINT` (V14).
- **Hand-written SQL** (custom migration): `app_current_org()`, `FORCE ROW LEVEL SECURITY`, policies if the `pgPolicy` helper is insufficient, column-level grants.
- **Bootstrap (`pnpm --filter @driftguard/db db:bootstrap`, D18):** idempotent; connects as the Postgres superuser or owner from the environment, creates `driftguard_app` if missing (password from `APP_DB_PASSWORD`), and sets `ALTER DEFAULT PRIVILEGES FOR ROLE <migrating role> … GRANT SELECT, INSERT` (default privileges are per database and per creating role, so it runs against the target database and names the role that will run the migrations). Run before migrations in dev, CI and the test harness. In real deployments role creation is infrastructure.
- **Audit (`pnpm --filter @driftguard/db db:audit`):** read-only SQL that returns violations of the project-consistency rules (§8) and run-pinning invariants (§3.3). Used by tests and by operators.
- **Applying:** a standalone `migrate` entrypoint (CI step, one-shot, deploy job). **Not** on API start-up: concurrent replicas race.
- **CI gates:** (1) `drizzle-kit check`, which verifies consistency of the generated migration history (V21); (2) re-running `generate` produces no diff, which is what proves schema and migrations agree (`check` does not); (3) integration tests apply all migrations to an empty Postgres 17; (4) the meta-tests in §8.
- **Config:** `.env.example` gets placeholders only: `DATABASE_MIGRATE_URL` (owner) and `APP_DB_PASSWORD`, with `DATABASE_URL` pointing at the fixed `driftguard_app` role (r4: there is no `APP_DB_USER`). `.env` is never opened.

## 8. Test plan

### 8.1 Scripts, projects and caching (OQ11)

- `pnpm test:unit` → `turbo run test:unit`: Vitest unit project in each package. **Needs no Docker.** `packages/db` unit tests cover `canonicalJson()`, hashes, the split-hash helper (M4 later), Zod schemas, `gate_policy` validation, and the run-pinning hash. ESLint `no-restricted-imports` forbids `testcontainers` and database drivers in unit-test files and `src/**`, so a unit test cannot silently depend on Docker.
- `pnpm test:integration` → `turbo run test:integration`: Vitest integration project (separate config file) with Testcontainers.
- `pnpm test` → `turbo run test:unit test:integration`: **runs both**; this is the CLAUDE.md gate and the command CI runs. Each package defines only the scripts it has; `packages/core` renames its `test` script to `test:unit`.
- **`test:integration` is never cached by Turbo:** `"cache": false` on that task (V23). Its result depends on the Docker daemon, the Postgres image and database behaviour, none of which are in Turbo's input hash, so a cached pass could hide a real failure. `test:unit` stays cached, with one explicit extra input: `packages/db/turbo.json` adds `$TURBO_ROOT$/docs/M1_SPEC.md` (plus `$TURBO_DEFAULT$`) because a db unit test parses the §6 privilege matrix from this file; without it a spec edit could leave a stale cached pass (shown and fixed in `docs/results/m1a-turbo-spec-input.txt`).
- Turbo's strict environment mode filters variables not listed (V23) and its docs do not list Docker variables among the built-in passthroughs, so the integration task lists the Docker/Testcontainers variables it needs in `passThroughEnv` explicitly (exact names taken from the Testcontainers docs at implementation; wildcard support there is not verified).
- CI runs `pnpm test` unchanged. That the hosted runner provides Docker is an assumption confirmed by the first CI run, not verified here.

### 8.2 Harness

One Postgres 17 container per test run (Testcontainers `PostgreSqlContainer`, V22), started in `globalSetup`. The container superuser is used **only** in harness code (global setup and the per-file `CREATE DATABASE … TEMPLATE` / `DROP DATABASE` helper, which cannot run as a lesser role), never in test bodies: it creates `driftguard_owner` (`NOSUPERUSER BYPASSRLS`, §6), runs `db:bootstrap`, then migrations run as `driftguard_owner` into a **template database**; each test file gets `CREATE DATABASE … TEMPLATE …`. **Every test body connects as `driftguard_app`.** Named exceptions that use the owner role: the migration test, the lifecycle `RESTRICT` test, the tamper-simulation test, and E6 in §9. Two more (r5): **RP1** installs and removes a fault-injecting trigger on `run_attempts` as the owner (the code under test runs as the app role and is not modified), and the **FORCE behavioural test** hands ownership of the tables to a fresh `NOSUPERUSER NOBYPASSRLS` role, created and dropped by harness code with the container superuser, because `FORCE` only changes behaviour for such an owner. Same major version as `docker-compose.yml`; tests do not depend on `docker compose up`. Rejected: per-test transaction rollback. It is fast but cannot test code that opens its own transactions, concurrency, or the pooled-connection behaviour required here.

### 8.3 Integration tests

| Group                           | Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| ------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Migrations                      | Apply from empty as owner; re-apply is a no-op; resulting schema equals the Drizzle schema (no drift).                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| **Role and privilege matrix**   | As the test connection: `rolsuper = false`, `rolbypassrls = false`, owns no tables, no `CREATE` on the schema; the full table/column privilege matrix equals the committed snapshot (§6: no `DELETE`, no `TRUNCATE`, column-level `UPDATE` only where listed). Runs first; if it fails, other results are meaningless.                                                                                                                                                                                                                                                                            |
| **Tenant meta-tests**           | Introspect `pg_catalog`: every table except `orgs` has `org_id uuid NOT NULL` and a PK starting with `org_id`; every FK (except to `orgs`) is composite and includes `org_id` on both sides; every table has RLS enabled and forced and a `tenant_isolation` policy. A future table that forgets tenancy fails CI.                                                                                                                                                                                                                                                                                |
| Cross-tenant, structural        | Two orgs seeded. For every FK edge, inserting a child in org B that references a parent in org A fails with SQLSTATE `23503`. Generated from the catalog, not hand-listed.                                                                                                                                                                                                                                                                                                                                                                                                                        |
| Cross-tenant, repository        | Parameterised over every exported repository method: called under org A, it never returns, updates or deletes org B rows (same ids, slugs and idempotency keys across orgs).                                                                                                                                                                                                                                                                                                                                                                                                                      |
| RLS behaviour                   | No tenant set → 0 rows (fail closed, no error); org A → only A; `INSERT` with another org's `org_id` rejected by `WITH CHECK`; `UPDATE` that changes `org_id` to another org rejected; org bootstrap path (§6) works for a new id and fails for a mismatched one. Pins the V8 behaviour (what `current_setting` returns after a transaction-local set).                                                                                                                                                                                                                                           |
| **Pooled-connection leak test** | See 8.4. Required by the r2 revision.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| **Same-project rule** (OQ8)     | See 8.5.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **Run pinning** (§3.3)          | See 8.6.                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| **`gate_mode` vs `tags`** (OQ7) | All four combinations (statistical/hard × tagged `security`/untagged) insert. Q4 and Q4t return only `statistical` cases (Q4t additionally only the tag); Q14 returns only `hard` cases regardless of tag. Changing a case's mode or tags yields a new revision with a different `content_hash` and a different run `suite_hash`.                                                                                                                                                                                                                                                                 |
| Constraints                     | Each `CHECK` accepts a valid and rejects an invalid row: result `status`/`score` coupling, `repeat_index` and `repeats` bounds, enum CHECKs match the TS/Zod unions, size limits on jsonb.                                                                                                                                                                                                                                                                                                                                                                                                        |
| Nesting and pairing             | `(run, case, repeat_index)` is unique. Hand-computed fixture (numbers worked out in the test file, not generated): per-case means, `n_repeats`, hard cases excluded, errored attempts counted, a changed case revision appears as unpaired. The stats-facing repository type exposes no attempt-level data.                                                                                                                                                                                                                                                                                       |
| Versioning                      | Same `config_hash` returns the existing agent version; a new case revision never alters the old row; Q6 returns the latest revision and respects `retired_at`.                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| Idempotency                     | Two concurrent inserts with the same key (separate connections) produce exactly one row; reuse of a key with a different `request_hash` is detected.                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| Lifecycle                       | As the app role, any `DELETE` fails with SQLSTATE `42501` (privilege). As owner, `RESTRICT` blocks deleting a parent that has children. Completed runs reject repository updates.                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Untrusted data                  | Hostile strings (SQL metacharacters, very large and deeply nested JSON) round-trip as data. **NUL characters and lone surrogates cannot** (r6, probed on PostgreSQL 17: NUL is rejected by `text` 22021 and `jsonb` 22P05; a lone surrogate is rejected by `jsonb` 22P02 and silently replaced by U+FFFD in `text`, which would corrupt a content hash), so they are rejected at the Zod boundary as `ValidationError` without echoing the value (ADR 0012). Values over the size limit and nesting over 64 levels are rejected cleanly, including a 100,000-deep array without a stack overflow. |

### 8.4 Pooled-connection leak test

What must be proven: a connection returned to the pool carries no tenant context. Each case records `pg_backend_pid()` so the test can assert the same physical connection was actually reused; a case that did not reuse one is a failed test, not a pass.

- **P1 commit:** pool `max = 1`. `withTenant(A)` writes and commits. On the next borrow, with no `withTenant`, `current_setting('app.org_id', true)` is NULL or empty (the test records which: this closes V8) and `SELECT count(*)` on every table returns 0.
- **P2 rollback on error:** `fn` throws inside `withTenant(A)`; the next borrow of the same connection sees no tenant.
- **P3 aborted transaction:** a statement fails mid-transaction (transaction left in aborted state); after release the next borrow is clean and usable.
- **P4 interleaving:** pool `max = 4`, a few hundred `withTenant` calls alternating org A and org B with seeded random delays and queries; each call asserts it only ever sees its own org's rows and its own `app.org_id`. Includes calls that overlap in time.
- **P5 cross-switch:** `withTenant(A)` followed immediately on the same connection by `withTenant(B)` sees only B rows, never a mix.
- **P6 misuse guard:** a source-level check that no module outside the test harness issues session-level `SET` or `set_config(..., false)`; a deliberate session-level `SET` in a test (documented as the failure we are guarding against) is shown to leak, which is why the lint rule exists.

### 8.5 Same-project rule tests (OQ8: org-only; ADR 0007)

The DB enforces org isolation only. These three invariants are checked by the repository on write, by the audit query on read, and by tests:

- **R1** `runs.project_id = datasets.project_id` for the run's `dataset_id`.
- **R2** `runs.project_id = agents.project_id` for the run's agent version's agent.
- **R3** every `run_attempts.case_id` belongs to the run's `dataset_id`.

Tests:

- **SP1** `createRun` with a dataset from another project (same org) is rejected with a typed `ProjectMismatch` error; nothing is written (transaction rolled back).
- **SP2** `createRun` with an agent version from another project (same org) is rejected the same way.
- **SP3** `createRun` with an explicit case-id list including a case from another dataset (same project, and separately another project) is rejected.
- **SP4** Characterisation test (owner role, tamper simulation): raw SQL **can** create a mismatched run — the database accepts it — and `db:audit` returns exactly that row for the right rule. This documents the known limit rather than hiding it.
- **SP5** After every integration test file, `db:audit` returns zero violations on the data the repository produced (a cheap global guard).
- **SP6** Registry meta-test: tables holding two or more FKs to distinct project-owned tables (`runs`, `run_attempts`) must each have a rule in the registry; adding such a table without a rule fails the test.
- **SP7** Cross-org variants of SP1–SP3 fail earlier, at the composite FK or RLS (confirms the stronger layer wins).

### 8.6 Run-pinning tests (§3.3)

- **RP1** `createRun` is atomic: a fault injected after the run row and some attempts are inserted leaves no run and no attempts.
- **RP2** `suite_hash` equals the hash recomputed from `run_attempts ⋈ cases` (`content_hash` included); it changes when any case in the manifest gets a new revision, flips `gate_mode` or tags, and does **not** change when a case is retired after the run was created, or when `repeats` differs.
- **RP3** As the app role, `UPDATE cases SET input = …`, `UPDATE agent_versions …` and `UPDATE run_attempts SET case_id = …` fail with `42501`; `UPDATE cases SET retired_at = now()` succeeds.
- **RP4** Tamper simulation (owner role changes a case's `input` without updating `content_hash`, and separately changes `content_hash`): `db:audit` reports the manifest mismatch.
- **RP5** Sealed manifest: the repository exposes no way to add attempts to an existing run; a direct insert (tamper simulation) makes `count(run_attempts) ≠ planned_attempts` and the audit reports it.
- **RP6** Pairing: baseline and candidate with equal `suite_hash` produce no unpaired cases in Q5; after one case is revised, Q5 shows exactly one baseline-only and one candidate-only case.
- **RP7** `engine_version` is stored; two runs with different values are surfaced by the repository's compatibility helper (the verdict logic that consumes it is M5).

## 9. EXPLAIN ANALYZE plan and fixed latency budgets

**Goal:** confirm each key query uses its intended index at realistic scale, meet the fixed budgets, justify every secondary index, and test the "tenant prefix" design under tenant skew and RLS. No result is claimed until the raw output is in `docs/results/`.

### 9.1 Data tiers

Row counts are derived from the run shape; the arithmetic is recorded in `docs/results/m1-tier-arithmetic.txt` (command output, 2026-12-14).

- `results = cases × repeats × checks × runs`
- `attempts = cases × repeats × runs`

| Tier | Largest-org shape (cases × repeats × checks × runs) | `run_attempts` | `results`  |
| ---- | --------------------------------------------------- | -------------- | ---------- |
| S    | 100 × 5 × 5 × 40                                    | 20,000         | 100,000    |
| M    | 1,000 × 5 × 5 × 200                                 | 1,000,000      | 5,000,000  |
| L    | 1,000 × 5 × 5 × 2,000                               | 10,000,000     | 50,000,000 |

Tenancy skew: each tier also contains 20 small orgs (50 cases × 3 repeats × 3 checks × 10 runs = 4,500 results each, 90,000 in total, about 1.8% of tier M) so the planner sees realistic selectivity. These tiers replace the r2 sizes (60k / 2M / 20M results) with the sizes you specified (~100k / ~5M / ~50M). Sizing reference (assumption, to validate with a pilot): 100 cases × 5 repeats × ~10 runs/day ≈ 5,000 attempts/day ≈ 1.825M attempts/year, so tier M's 1M attempts is roughly seven months of that usage.

### 9.2 Budgets (fixed; set by you on 2026-12-14)

Measured at **tier M**, on a **laptop running Postgres in Docker**, as **p95**.

| Query                    | Budget (p95) | Measured on                                                                                                             |
| ------------------------ | ------------ | ----------------------------------------------------------------------------------------------------------------------- |
| Q2 reusable baseline     | ≤ 50 ms      | largest org                                                                                                             |
| Q1 run list (page of 50) | ≤ 100 ms     | largest org                                                                                                             |
| Q4 per-case scores       | ≤ 300 ms     | one run of the largest org: 1,000 cases × 5 repeats = 5,000 attempts and 25,000 results rows; one check = 5,000 results |
| Q4t (tag-filtered)       | ≤ 300 ms     | same run, one tag                                                                                                       |
| Q5 paired inputs         | ≤ 300 ms     | two such runs                                                                                                           |

Q3, Q6, Q7, Q9, Q13 and Q14 have no budget; they are reported. **Budgets are fixed: any later change needs a dated note in the change log below with a reason; the original row is never edited.**

How p95 is measured (so it cannot drift):

- **Definition:** client-observed wall time of the repository call, including `withTenant`'s transaction and `set_config` round trips, as `driftguard_app`, from a Node client to the Docker Postgres on the same machine, concurrency 1.
- **Samples:** at least 500 executions per query after a warm-up of at least 50, with parameters drawn at random from the generated data (runs, projects, tags) so one cached row is not hit repeatedly. Report p50, p95, max and the number of samples. A concurrency-4 run is also reported, not budgeted.
- **Cold runs** (after a restart) are recorded and reported but not budgeted.
- **Hardware documented** in `docs/results/m1-explain/environment.md` before any measurement: CPU model and core count, RAM, storage type, OS and WSL2 version, Docker version and its CPU/memory limits, `SELECT version()`, the values of `shared_buffers`, `work_mem`, `random_page_cost`, `effective_cache_size`, `jit`, laptop on mains power and otherwise idle.
- **Budget miss:** the query's budget stays; M1 is not done for that query unless a plan or schema change brings it inside, or a dated change-log note below is added. A miss on Q4/Q5 is the trigger for the denormalisation experiment E2 (D15).

| Date | Budget | Old → new | Reason       |
| ---- | ------ | --------- | ------------ |
| —    | —      | —         | (no changes) |

### 9.3 Procedure

**Environment.** The compose Postgres 17 service, in a dedicated throwaway database (never the dev database). `ANALYZE` after loading. The generator lives in `packages/db/bench/` (not shipped), with a seeded RNG so data is reproducible. **All measured queries run as `driftguard_app` with the tenant set via `withTenant`**, because RLS adds quals to every plan; owner-role runs exist only for E6. Write statements are measured inside `BEGIN … ROLLBACK`.

**Per query (Q1–Q7, Q9, Q13, Q14, Q4t):**

1. **Write the hypothesis first**, in `docs/results/m1-explain/hypotheses.md`: expected plan nodes (Index Scan / Index Only Scan / Hash Join), expected index, and the falsifier ("a Seq Scan on `run_attempts`, or estimated rows off by more than 10× from actual, means the hypothesis failed"). Commit the hypotheses and the budgets before running.
2. Run `EXPLAIN (ANALYZE, BUFFERS, SETTINGS)` once per query and tier for plan inspection. Save raw output under `docs/results/m1-explain/<query>-<tier>.txt`. Timing for the budgets comes from the p95 procedure above, not from single EXPLAIN runs.
3. Run on the **largest** org (budgeted) and on a **tiny** org (reported).
4. For parameterised queries, execute the prepared statement 6+ times to observe the switch from custom to generic plans, and record whether the generic plan stays acceptable under skew (a known way for a tenant-skewed workload to regress).
5. Compare against what we would change: missing index, wrong column order, partial-index predicate not matching, row-estimate error.

**Specific experiments.**

- **E1 Index justification (keep-or-remove rule):** each secondary index in §5 is dropped in turn at tier M; if no query in the catalogue is measurably worse without it, it is removed ("measurably" = outside the observed spread; no thresholds invented).
- **E2 Q4/Q5 join vs denormalisation (D15):** measure the normalised plan first. Build the denormalised variant only if Q4/Q5 exceed their budget; report both.
- **E3 Q6 `DISTINCT ON` vs a hypothetical `is_current` flag (D11):** measure the `DISTINCT ON` plan only; the flag is built only if it fails a budget we set for it in a dated note.
- **E4 Write amplification:** bulk-insert `run_attempts` and `results` with the full index set versus PK/UNIQUE only; report rows/s and `pg_indexes_size`. Guards against over-indexing the hottest tables.
- **E5 Parent-delete check cost:** as owner, time `DELETE` of an unreferenced `agent_versions` and `datasets` row, where child FKs are unindexed, at tier M.
- **E6 RLS overhead:** the same queries as owner role (RLS bypassed) versus the app role, to quantify the plan and timing cost of the policy, including whether `app_current_org()` is inlined and used as an index qual.
- **E7 Tag filter:** Q4t with and without a hypothetical GIN index on `tags`; built only if Q4t misses its budget.

**Output:** `docs/results/m1-explain/summary.md`, every number copied from a raw file, plus any index or schema change the results forced (with the reason).

## 10. Package layout, deliverables and definition of done

```
packages/
  core/          # + canonicalJson, hashes, Zod schemas for jsonb (pure, unit-tested); test -> test:unit
  db/            # @driftguard/db
    src/schema/  # one file per aggregate (tenancy, datasets, agents, runs)
    src/repo/    # withTenant(orgId, fn), tenant-bound repositories, createRun (atomic manifest)
    src/bootstrap/ # db:bootstrap (roles, default privileges)
    src/audit/   # db:audit (project-consistency rules R1-R3, run-pinning invariants)
    drizzle/     # committed SQL migrations
    bench/       # data generator + EXPLAIN/p95 scripts (not exported)
    test/        # integration tests, Testcontainers harness
```

Dependencies to add. These are the `latest` versions on 2026-12-14 (V17, V22, V25, V26); the lockfile at install time is the record, and the repo's own catalog pins win for tools it already pins: `drizzle-orm` 0.45.4, `drizzle-kit` 0.31.11, `pg` 8.23.1, `zod` 4.6.7, `uuid` 14.0.3, `testcontainers` and `@testcontainers/postgresql` 12.2.2. All declare Node engine ranges satisfied by the repo's Node 26 (V22, V24, V26). Confirm at implementation: the driver's prepared-statement behaviour against the plan-cache experiment in §9.3.

**ADRs to write in M1:**

- 0003 tenant model: composite keys, repository, RLS, roles, privileges (D1, D17, D18).
- 0004 versioning, immutability and run pinning (D4, D8, D19, §3.3).
- 0005 IDs, enums and jsonb typing (D3, D6).
- 0006 gate data model: `gate_mode` vs `tags`, hard vs statistical, comparison vs verdict design (D9, D10); M1 implements only `gate_mode`, `tags` and `gate_policy.on_inconclusive`.
- **0007 org-only tenancy boundary and the same-project rule** (D2, OQ8): why project is not in the keys, the three rules R1–R3, how they are enforced (repository, audit, tests) and what would make us revisit (project-level permissions).
- 0008 Drizzle release line and custom migrations (D20).
- Close the item deferred in ADR 0002: record the `exactOptionalPropertyTypes` decision after trying it with Drizzle + Zod types.

**Definition of done** (CLAUDE.md): `pnpm lint && pnpm typecheck && pnpm test` pass, and `pnpm test:unit` passes with Docker stopped; `pnpm format:check` passes; migrations generated with no diff; EXPLAIN raw outputs, environment file and summary in `docs/results/`, with every budgeted query inside its fixed budget or covered by a dated note; no secrets or debug code; `.env.example` updated; `CLAUDE.md` Commands updated (for your approval); the final message gives 4–5 rationale bullets, exact verify commands and a suggested commit message. I will not commit.

## 11. Known limits and failure modes (carried forward, not solved here)

- **Baseline noise is shared.** A cached baseline is one noise sample reused by every PR compared against it; a lucky or unlucky baseline biases every verdict. M5 needs a refresh policy and the baseline's age/N in the verdict (OQ14, deferred to M5).
- **Replay degeneracy.** A replay-vs-replay comparison of identical recorded outputs has zero variance and a zero-width CI that looks conclusive. M3's recording key must include the repeat index so replay reproduces the recorded sample distribution, and M5 must refuse or flag replay-vs-replay comparisons.
- **Model drift under one config.** A provider can change a model behind an alias. `agent_versions.config` should pin a model snapshot id where available, and `run_attempts.resolved_model` records what actually ran.
- **Check-engine drift.** `runs.engine_version` makes a changed check implementation visible, but only if it is bumped when check behaviour changes; that discipline is M3's.
- **Small `n_paired`.** Bootstrap percentile intervals and the SD used for power guidance can be unreliable with few cases; M5's simulation must measure coverage rather than assume it.
- **Kappa limits (M4).** Kappa is unstable under skewed class prevalence and wide with small label sets; hence the stored confusion counts, observed agreement and CI. Repeated looks at the holdout while iterating on a judge make it optimistic; `judge_calibrations` keeps every evaluation so the count of holdout evaluations is reportable.
- **RLS limits.** RLS protects against missing filters, not against a caller who passes the wrong `orgId` to `withTenant`; that is M2's authorisation job. The migration (owner) role must never be used by the application.
- **Same-project rule is not structural** (D2): direct SQL by a privileged role can violate it; the audit detects it.
- **Residual mutability.** A completed run's status columns and an attempt's `output` remain updatable by privilege (D8).
- **Sensitive data.** Case inputs and agent outputs are stored as plaintext jsonb. No secret/PII scanning or retention policy in M1.

## 12. Decisions and open questions

### Resolved

- **Scope (r2):** M1 migrations cover nine tables through M3; the M4/M5 tables stay as design (§3.B).
- **OQ1 RLS (r2):** in M1; non-owner non-superuser role for the app and tests; transaction-local tenant context; pooled-connection leak test (§6, §8.4).
- **OQ2:** `run_attempts` = one agent invocation (case × repeat); `results` = one score per attempt per check.
- **OQ4:** inconclusive defaults to a **neutral** check; per-project `on_inconclusive: 'block'` option.
- **OQ7:** hard cases are excluded from the statistical set. `gate_mode` (`statistical|hard`) is a separate column from `tags` (§3.A), so a large security suite can be a statistical metric while a few critical cases are hard gates. Tested (§8.3).
- **OQ8:** org-only. ADR 0007 and the same-project tests (§8.5) added.
- **OQ9:** no foreign keys to Better Auth tables in M1.
- **OQ10:** tier sizes derived from run shape (§9.1); p95 budgets at M fixed (§9.2): Q2 ≤ 50 ms, Q1 ≤ 100 ms, Q4/Q5 ≤ 300 ms.
- **OQ11:** integration tests are part of `pnpm test`; a Docker-free `pnpm test:unit` exists; integration tasks are not cached by Turbo (§8.1).

### Deferred (decision milestone named)

| Question                                                         | Decided at                                                                            | Until then                                                                                                                                                                                                                                                                                                      |
| ---------------------------------------------------------------- | ------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| OQ3 Hard-gate semantics (absolute vs baseline-relative, waivers) | **M5**, at the start of the verdict design (needed before the M8 security suite)      | M1 stores `gate_mode`; recommendation on record: absolute, waivers later                                                                                                                                                                                                                                        |
| OQ5 Tolerance (absolute vs relative; no default)                 | **M5**                                                                                | `gate_policy` holds no tolerance in M1                                                                                                                                                                                                                                                                          |
| OQ6 Errored attempts (agent errors score 0 vs excluded)          | **M3**, when the runner defines what rows an agent error writes                       | Schema stores `error_kind`, retains all attempts (D13)                                                                                                                                                                                                                                                          |
| OQ15 Errored-attempt policy in verdicts (r6; follows OQ6)        | **M5**, with the verdict design; OQ6 (M3) fixes only which rows an agent error writes | Q4/Q5 exclude errored attempts ("informative missingness": a regression that increases errors is invisible to Q5); Q3/Q7 report them. **Q5 must never be the sole input to a verdict**: M5 must read Q3/Q7 too and decide whether errors count as failures, block, or make a comparison inconclusive (ADR 0011) |
| OQ13 First user and realistic suite size                         | **M5**, before the simulation harness sets suite sizes (informs the pilot)            | Plan §2 hypothesis stands, flagged as untested                                                                                                                                                                                                                                                                  |
| OQ14 Baseline refresh policy                                     | **M5**                                                                                | Baselines are reusable only on exact `suite_hash` match (Q2); no staleness policy yet                                                                                                                                                                                                                           |

OQ12 (provisional tables) was closed by the r2 scope cut.

Pointers from S1 (statistics engine, `docs/STATS_SPEC.md` §12, 2026-12-17; the table above is unchanged):

- **OQ3:** still M5. S1 fixes only that hard cases never reach the engine, hard items sit outside the Holm family, and the overall verdict is the worst item.
- **OQ5:** resolved in S1 spec §5: absolute δ in score units, required per metric, no default, 0.05 recommended.
- **OQ13:** still open (needs a real pilot suite); the S1 simulation covers 20–5,000 cases so no method choice depends on a guessed size.
- **OQ14:** still M5; S1 group G5 supplies evidence on how errors cluster across PRs that share a baseline.

### Design choices made in r3 (no decision needed unless you object)

- **Stable Drizzle line (D20):** the current docs describe the v1 release candidate; the installable `latest` is 0.45.4. Stated in ADR 0008. If you would rather use the RC, say so before implementation.
- **No `DELETE`/`TRUNCATE` for the app role, and column-level `UPDATE` on every table that has `UPDATE`** (r4 extended this from `cases`, `runs`, `run_attempts` to all nine; §6). This makes immutability a database guarantee but means purge and deletion jobs need another role.
- **`runs.engine_version`** column added (gap 4 in §3.3).
- **p95 measurement definition** (§9.2: client-observed, concurrency 1, ≥ 500 samples, random parameters). The budgets themselves are unchanged.
- **Q4t and Q14** added to the query catalogue (tag-filtered metric; hard-gate scan).
- **`set_config(..., true)`** instead of a literal `SET LOCAL` (V6, V9); roles by `db:bootstrap` (D18); `results` check-only shape (D16); `gate_policy` carries only `on_inconclusive` in M1.

## 13. Verification of former "(verify)" items (2026-12-14)

Full evidence (URLs and quoted passages) is in `docs/results/m1-spec-verification-2026-12-14.md`. Summary:

| #       | Item                                                                                       | Status                                                                                                                                   |
| ------- | ------------------------------------------------------------------------------------------ | ---------------------------------------------------------------------------------------------------------------------------------------- |
| V1      | Postgres 17 lacks `uuidv7()`; 18 has it                                                    | Verified. Side note: Postgres 19 is now current; 17 remains supported, spec stays on 17                                                  |
| V2–V5   | RLS: owner/`FORCE`/`BYPASSRLS`; FK checks bypass RLS; `TRUNCATE` exempt; default-deny      | Verified                                                                                                                                 |
| V6–V7   | `set_config(..., true)` is transaction-local; `current_setting(..., true)` NULL when unset | Verified                                                                                                                                 |
| V8      | Empty string vs NULL after a transaction-local set                                         | **Observed (M1a, test P1, Postgres 17.x):** the empty string `''`, not NULL. Still undocumented; `NULLIF` kept, behaviour pinned by test |
| V9      | `SET` cannot take bind parameters                                                          | Inferred from `PREPARE` docs, not stated directly                                                                                        |
| V10     | Two-part custom setting names                                                              | Verified                                                                                                                                 |
| V11–V12 | Column-level `UPDATE` grants; `ALTER DEFAULT PRIVILEGES` for future objects                | Verified                                                                                                                                 |
| V13–V14 | `CREATE INDEX CONCURRENTLY` not in a transaction; `NOT VALID`/`VALIDATE` for CHECK and FK  | Verified                                                                                                                                 |
| V15     | `DROP NOT NULL` is cheap                                                                   | **Not documented.** Measure when the M4 migration is written                                                                             |
| V16     | Role options (`NOBYPASSRLS` etc.)                                                          | Verified                                                                                                                                 |
| V17     | Drizzle release line                                                                       | Decision: stable 0.45.4 / kit 0.31.11 (D20); docs describe v1                                                                            |
| V18     | Drizzle RLS API                                                                            | Verified in 0.45.4: `.enableRLS()`, `pgPolicy`; no `FORCE` in docs → custom SQL                                                          |
| V19     | Partial indexes, CHECK, composite FKs in schema                                            | Verified in 0.45.4 types                                                                                                                 |
| V20     | Migrator transaction wrapping                                                              | Verified: all pending migrations in one transaction (0.45.4 source); `CONCURRENTLY` impossible there                                     |
| V21     | `drizzle-kit check`, `generate --custom`, `migrate`                                        | Verified in 0.31.11; `check` validates history consistency only                                                                          |
| V22     | Testcontainers Postgres module; Node engines                                               | Verified                                                                                                                                 |
| V23     | Turbo per-task `cache: false`; strict env                                                  | Verified; Docker variables must be passed through explicitly                                                                             |
| V24     | Vitest projects / `--project`                                                              | Verified                                                                                                                                 |
| V25     | `uuid` v7                                                                                  | Verified                                                                                                                                 |
| V26     | Other package versions                                                                     | Recorded (latest on 2026-12-14)                                                                                                          |

**Still unconfirmed, to be confirmed at implementation (not verifiable without running software):** V15 (above; V8 was settled by P1 in M1a); the driver's prepared-statement behaviour with Drizzle; exact Testcontainers environment-variable names for Turbo `passThroughEnv`; that the CI runner provides Docker.

## 14. Milestone split and the M1b checklist

M1a (database foundation) is implemented: bootstrap, migrations `0000`–`0002`, the Testcontainers harness, role/privilege, tenant meta, structural cross-tenant, RLS, pooled-connection leak (P1–P6), constraint and migration tests, `db:check`, ADRs 0003 and 0008. Its verification output is `docs/results/m1a-verify.txt`.

**M1b-1 (implemented, 2026-12-15):** the repository layer and `createRun`; `canonicalJson`, hashes and the Zod schemas in `packages/core`; the ESLint boundary and SQL rules; the repository cross-tenant, enum-CHECK, behavioural-FORCE, same-project (SP1–SP3, SP7), run-pinning (RP1–RP3), idempotency (sequential and concurrent), large-run and bind-limit tests; ADRs 0004, 0005, 0007, 0009 and the `exactOptionalPropertyTypes` item in ADR 0002. Output: `docs/results/m1b1-verify.txt`.

**M1b-2a (implemented, 2026-12-15):** `db:audit` (rules R1–R3, P1–P4; with it SP4–SP6, RP4, RP5), Q2–Q5, Q4t, Q7, Q9, Q13, Q14 as repository methods, `runs.transition` (compare-and-set state machine), RP6 and RP7's compatibility helper (`runs.checkCompatibility`, field `sameSuite`), the nesting/pairing, `gate_mode`-vs-`tags`, versioning, lifecycle and untrusted-data groups, the clean-text boundary (NUL, lone surrogates), the iterative JSON shape check, the 1.5 MiB `jsonb::text` backstop with the boundary's `jsonbTextBytes` (migration 0003), ADRs 0004 (addendum), 0005 (correction), 0006, 0010, 0011, 0012. Output: `docs/results/m1b2a-verify.txt`, probes in `docs/results/m1b2a-probes.txt`. **M1b-2b (implemented, 2026-12-16):** the in-database seeder and benchmark (`packages/db/bench`, `pnpm --filter @driftguard/db bench`, not part of `pnpm test` or CI), tier M measured, EXPLAIN plans, the five p95 budgets (all PASS warm), the `results (org_id, attempt_id)` index (migration 0004, FK-policy test), the 100,000 cap kept, sabotage proof, ADR 0013. Output: `docs/results/m1b2b-bench.txt`, predictions `docs/results/m1b2b-hypotheses.md`. **Still open:** experiments E1, E3, E5, E6 (E4 partial; E2 and E7 not triggered), the Q1 plan finding (fatal assertion; the bench exits 2 until explained), the CLAUDE.md Commands update.

**M1b checklist** (`[x]` = done in M1b-1, M1b-2a or M1b-2b):

- [x] Repository layer: `withTenant(orgId, fn)` as the package's only export plus tenant-bound repositories (a minimal, unexported `withTenant` exists from M1a); ESLint `no-restricted-imports` so apps cannot import the schema or a raw client; ESLint ban on session-level `SET` / `set_config(..., false)` (the P6a unit test is the interim guard).
- [x] `createRun` (atomic manifest, §3.3 r4: compute `planned_attempts` and `suite_hash` before the run `INSERT`), idempotency keys, the same-project checks R1–R3, tests SP1–SP7 and RP1–RP7. _M1b-1 did:_ `createRun`, idempotency keys (sequential and concurrent), R1–R3, SP1–SP3, SP7, RP1–RP3, `engine_version` stored. _M1b-2a did:_ SP4–SP6 and RP4, RP5 (via `db:audit`), RP6 (Q5), RP7's compatibility helper.
- [x] `db:audit` (project-consistency rules, run-pinning invariants).
- [x] Cross-tenant repository test, parameterised over every exported repository method (§8.3).
- [x] **Enum CHECKs vs TS/Zod unions test:** every `CHECK (col IN (...))` in the database equals the corresponding TypeScript union and Zod enum (D6). M1a tests each CHECK's accept/reject behaviour only; the union side does not exist until `packages/core` has the Zod schemas.
- [x] `packages/core`: `canonicalJson()`, hashes, Zod schemas for jsonb (including `gate_policy`), with unit tests.
- [x] Nesting/pairing, `gate_mode` vs `tags`, versioning, lifecycle and untrusted-data integration tests (§8.3). (Concurrent idempotency was done in M1b-1; basic repository behaviour tests exist in `repositories.test.ts`.)
- [x] Seed/bench generator, EXPLAIN plans, p95 budgets (§9): done in M1b-2b (ADR 0013). Q1's plan assertion is a known failing finding.
- [ ] Experiments E1–E7 (§9): **E1, E3, E5, E6 are OPEN** (not run); E2 and E7 were not triggered (Q4, Q4t, Q5 pass with the index); E4 is partial (`results` with and without the new index only).
- [x] Decided **FK index policy for `results.attempt_id`**: add `results (org_id, attempt_id)` (migration 0004; ADR 0013). _Original text:_ §5 says a >1M-row FK always has an index with the FK column right after `org_id`, but the only index covering it is the partial unique `(org_id, attempt_id, check_name) WHERE scorer_kind = 'check'`, which the planner cannot use for a join that does not repeat that predicate. M1a followed the explicit §5 index list; measure Q4/Q5 and E1 before adding `results (org_id, attempt_id)`.
- [x] Behavioural test for `FORCE ROW LEVEL SECURITY` (needs a non-superuser, non-`BYPASSRLS` owner; M1a verifies it structurally from the catalog only).
- [x] ADRs 0004–0007; close the `exactOptionalPropertyTypes` item from ADR 0002. _M1b-1 wrote 0004, 0005, 0007, plus 0009 (no slow work in `withTenant`) and closed the ADR 0002 item; M1b-2a wrote 0006 (gate data model), 0010 (`db:audit`), 0011 (stats read model), 0012 (clean text) and the 0004 addendum._
- [ ] `CLAUDE.md` Commands update (adds `test:unit`, `test:integration`, `db:*`), for the user's approval.
- [ ] Confirm that the hosted CI runner provides Docker (first CI run).
