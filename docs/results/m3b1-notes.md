# M3b-1 notes: result fields for M5, gaps, proposed amendments and hand-offs

Written 2027-01-01 for the M3b-1 slice (`docs/adr/0020-provider-abstraction-record-replay.md`). Nothing here edits a spec:
the spec files (`M1_SPEC`, `M2_SPEC`, `STATS_SPEC`), `CLAUDE.md` and `PROJECT_PLAN.md` are untouched, and every proposed
amendment below is only a proposal for the owner. No number in this file is a measurement unless it names its evidence
file.

## 1. What a per-attempt result must carry for M5 (notes only, no persistence in this slice)

- **Identity and pairing:** org, run, the pinned `case_id`, `repeat_index`; run-level `agent_version_id`, `dataset_id`,
  `suite_hash`, `engine_version`, `mode`, `repeats`.
- **Outcome:** `status`, `error_kind`, `error_message`, `tries`.
- **Output:** `output`, `resolved_model`.
- **Cost and speed:** `latency_ms`, tokens, `cost_usd`.
- **Per check:** `check_name`, `status` (ok or error), `score` in [0,1], `passed`, `details`.
- **Case-level (joined):** `gate_mode`, `tags`.
- **New from M3b:** `requestHash` per call, the key version, `origin` (`live` or `recorded`), and the run's `recordingId`.

## 2. Gaps found (each is a question for the owner, not a decision)

1. STATS needs a `scale` (binary or continuous) per check and M1 has no source for it (`caseCheckSchema.kind` is free
   text).
2. STATS "binary" means every score is exactly 0 or 1, while M1 `results.score` allows any value in [0,1] and nothing
   couples `passed` to `score`.
3. Within-case variance for continuous scores is a read-model extension, not a schema gap (already in the M5 backlog).
4. Two different "engine versions": `runs.engine_version` is the check engine (M1 section 3.3.5) and the STATS
   `ENGINE_VERSION` is the stats engine (section 8.1). Both surface as `engineVersion`.
5. The replay-vs-replay refusal (M1 section 11, STATS section 15) needs to know WHICH recording: two replays of the same
   set are degenerate, replays of different sets are legitimate. `runs` has no `recording_id`, and a record run is
   `mode='live'` because `RUN_MODES` has no `record`.
6. `error_kind` (`agent|infra`) loses the provider kind that the OQ15 retry policy may need.
7. An attempt with several calls (a tool loop) has single latency, token and model columns: the aggregation has to be
   specified.
8. For a replayed attempt, is `cost_usd` the actual 0 or the recorded counterfactual? The charter's Cost metric depends
   on the answer.
9. OQ6 (M3) is not decided here; a mapping from provider kind to `error_kind` is only proposed (section 3).

## 3. Proposed amendments (proposals only)

- **M1:** add `runs.recording_id` (nullable), a provider `error_code` next to `error_kind`, and a defined mapping for
  record runs. M1 section 11 (the repeat dimension in the key) is now satisfied by `sampleIndex`.
- **Mapping proposal for OQ6:** `timeout`, `rate_limit`, `unavailable` -> `infra` (retried by M3d on `retryable`);
  `auth` -> `infra` and fail fast; `invalid_request` and `content_filter` (input-side) -> to be decided with the owner,
  because an input-side refusal may be agent behaviour (see M8 below); `unknown` -> `infra`, not retried.

## 4. Hand-offs

- **M3b-2 (live AI-SDK adapter):** implement `ProviderAdapter`; map SDK and HTTP errors to the seven kinds and drop the
  raw error (keep at most an HTTP status); apply the `content_filter` rule (a completion exists -> `finishReason`,
  otherwise `ProviderError`); add a CI guard that refuses `live` and `record` modes when no key is present; test the
  error mapping against recorded SDK error shapes; decide how the SDK version enters the key or the entry meta (it is
  invisible to the key today).
- **M3c (runner), including OQ6:** `sampleIndex` = `repeat_index`; `recordingId` = the id of the run that recorded the
  set; a recording set is written by exactly one run; OQ6 (error kinds versus `error_kind`). **Add a lint rule in every
  consuming package that forbids importing `@driftguard/providers/testing` from production code:**
  `createInspectableMemoryRecordingStore().dump()` returns the entries of every org and `writeRaw` bypasses every check.
- **M3d (retries and DLQ):** retry exactly on `ProviderError.retryable`; `CacheMissError` and `RecordingIntegrityError`
  fail the run (they are not `ProviderError`s and are not retried).
- **M5:** replay-versus-replay detection needs the recording id (`runs.recording_id`, see section 3).
- **M8 (security suite):** the suite will hit provider refusals. ADR 0020 names the limit: input-side `content_filter`
  refusals are not replayable, because errors are never recorded, so a replay of such a case throws `CacheMissError`.
  The likely fix is a recorded REFUSAL OUTCOME that stores the kind only, no message. Decide this before M8 relies on
  replaying refusals.
- **Database-backed `RecordingStore` (any later slice):**
  1. Enforce the org by RLS under `withTenant(orgId, ...)` (ADR 0003): a `recordings` table with `org_id`, the
     composite key and a `tenant_isolation` policy. Keep verify-on-read as a second layer. Per ADR 0009 the provider
     call must never sit inside a `withTenant` transaction: `get` opens its own short transaction, the live call runs
     outside it, `putIfAbsent` opens another.
  2. Deletion and retention: with D5 (`ON DELETE RESTRICT`, no app-role `DELETE`), deleting an org or project needs a
     purge routine run by a privileged role that removes recordings first. The file store has no delete in this slice.
     Requests and responses hold user prompts and model output, so retention and purge must be decided before any real
     data is recorded.
  3. Per-sample entries duplicate the request; storage grows with repeats times request size. Not measured here. The DB
     store should keep the request once per (`recordingId`, `requestHash`) and reference it from sample rows.

## 5. Evidence map (all under `docs/results/`)

- Predictions, observed values and score card: `m3b1-predictions.md`.
- Baselines: `m3b1-baseline-*`; debug-code grep: `m3b1-debug-grep-baseline.txt` and `m3b1-debug-grep-final.txt`.
- Red and green runs per commit: `m3b1-c3-*` to `m3b1-c10-*`; failed runs keep a `FAILED` label in the name.
- Sabotage S1-S19: `m3b1-sab-*`. Lint gate proof: `m3b1-lint-probe-*`. Golden digests: `m3b1-golden-oracle.txt`.
- Post-change integration runs (NOT baselines): `m3b1-post-*`. Final verify: `m3b1-final-*`. Privacy: `m3b1-privacy.txt`.

## 6. Proposed `CLAUDE.md` Commands lines (proposal only, not edited)

```bash
pnpm --filter @driftguard/providers test:unit    # provider layer: no Docker, no network, no API key
pnpm --filter @driftguard/providers lint         # includes the no-network / no-clock boundary
```
