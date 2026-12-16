# ADR 0004: Versioning, immutability and run pinning

Status: accepted (M1b-1). Addendum for the run state machine and the audit: M1b-2a (below). Spec:
`docs/M1_SPEC.md` §3.3, D4, D8, D19.

## Context

A regression verdict compares two runs case by case. That is only meaningful if both runs used exactly the
cases we think they did, and if a case id can never come to mean something else later.

## Decision

- **Cases are immutable revision rows.** `createRevision` inserts `revision = latest + 1`. The app role cannot
  `UPDATE` anything on `cases` except `retired_at` (column-level grants, D8). `agent_versions` has no
  `UPDATE` privilege at all.
- **Identical content makes no new revision.** If the content hash equals the latest revision's and that
  revision is not retired, `createRevision` returns it (`created: false`). Otherwise a spurious revision
  would change `suite_hash` and defeat baseline reuse. A retired latest revision is _not_ reused: creating
  the same content again re-activates the key as a new revision. Same rule for agent versions: same
  `config_hash` returns the existing version.
- **`createRun` is one transaction** (spec §3.3): resolve the case set, compute `planned_attempts` and
  `suite_hash`, insert the run, bulk-insert every attempt, commit. `planned_attempts` and `suite_hash` are
  computed before the run `INSERT` because the grants make them immutable afterwards (r4).
- **Case set resolution.** Default: the latest revision of every key, retired keys excluded (Q6; a key whose
  latest revision is retired is gone, it does not fall back to an older one). Explicit list: any revision,
  retired ones allowed (to reproduce an old run), but never two revisions of one key, which would count one
  logical case twice.
- **`suite_hash`** = SHA-256 of the canonical JSON of the `[case_id, content_hash]` pairs sorted by case id.
  It excludes repeats, retirement, mode and agent version. A test recomputes it from `run_attempts ⋈ cases`
  with independent code.
- **Idempotency** (spec Q10, D14): a nullable `idempotency_key` with a unique index. `createRun` first looks
  the key up (cheap replay), then `INSERT ... ON CONFLICT DO NOTHING`; a concurrent caller blocks on the
  unique index until the winner commits, then reads it. `request_hash` is the SHA-256 of the canonical,
  normalised request (case ids as a set); same key + different hash is `IdempotencyConflictError`.
- **Attempt chunking.** Attempt rows go in chunks derived from the bind-parameter limit (ADR 0005).
- **`engine_version`** is stored on the run; the check that consumes it is M5's.

## Rejected alternatives

- `dataset_versions` snapshot table plus a join table (D19): copies membership per snapshot and adds a join to
  the hot paths for the sake of a label.
- `BEFORE UPDATE` triggers for immutability (D8): per-row cost on the hot path and hidden behaviour; privileges
  give a database-level guarantee for free.
- Always creating a revision on edit: simpler, but turns every no-op save into a new suite.

## Trade-offs and known limits

- Any real case edit changes `suite_hash`, so a cached baseline for the edited suite is not reused.
- Completed runs' status columns and an attempt's `output` stay updatable by privilege (D8); only the
  repository forbids it. The audit that recomputes `suite_hash` and counts attempts (`db:audit`, ADR 0010;
  SP4–SP6, RP4–RP5) landed in M1b-2a. It does not check run status against attempts: a raw
  `UPDATE runs SET status` by the app role is allowed and not detected (tested as an accepted residual).
- Concurrent creation of different agent configs can race for the same version number; the loser gets
  `ConflictError` and retries.

## Addendum (M1b-2a): the run state machine, `runs.transition`

**Decision.** `runs.transition(runId, to, {error?})` is the only status writer. In order:

1. Validate input (Zod): `to` is a run status; `error` is 1–10,000 clean characters and only allowed with
   `failed` or `canceled`. Invalid input is a `ValidationError`.
2. Read the run. Missing (or another tenant's, which RLS makes indistinguishable) is `NotFoundError`.
3. **Legality.** `queued → running | canceled`; `running → completed | failed | canceled`; nothing else.
   `completed`, `failed`, `canceled` are terminal. A transition to the state the run is already in is illegal,
   never a silent no-op, so a retried caller learns that its first attempt already won. `IllegalTransitionError`.
4. **Invariants** (`ManifestInvariantError`, with a reason): on `queued → running` and on `→ completed`, the
   manifest is sealed: `count(run_attempts) = planned_attempts` (`manifest_count`) and
   `count(distinct case_id) × repeats = planned_attempts` (`manifest_shape`). **On `→ completed` only,
   additionally: no attempt is queued or running** (`attempts_not_terminal`); succeeded, errored and canceled
   attempts may be mixed. **`failed` and `canceled` are never blocked by any invariant**: they are the way out
   of a broken run, including one whose manifest was tampered with.
5. **Compare-and-set:** `UPDATE runs SET status = $to, … WHERE status = $from RETURNING *`, with `started_at =
now()` on `running` and `finished_at = now()` on a terminal state (the database clock, so two services
   with different clocks cannot disagree). Zero rows returned means another transaction moved the run
   between the read and the write; the repository re-reads and throws `IllegalTransitionError` with
   `concurrent = true` and the status it found. It does not retry from the new state: of two simultaneous
   callers exactly one wins, and the loser is told so.

**Trade-offs and known limits.**

- The invariant read (step 4) and the status write (step 5) are separate statements in one transaction, so a
  concurrent write to `run_attempts` can land between them. The M3 runner is the only writer of attempt status
  and settles attempts before it asks for `completed`, so the window is not reachable by the intended flow; a
  stricter guarantee would need `SELECT … FOR UPDATE` on the run and its attempts, which serialises every
  attempt update behind the transition. Not paid for in M1.
- `completed → *` is refused by the repository only. The app role still holds `UPDATE (status, …)` on `runs`
  (D8), so a raw writer can reopen a completed run; the lifecycle test pins this as an accepted residual and
  `db:audit` does not look at run status.

**Rejected alternative: a database trigger enforcing the state machine** (`BEFORE UPDATE OF status ON runs`).
It would close the residual above for every writer, the owner role included. Rejected because: the three typed
errors would have to be decoded from `RAISE` text or custom SQLSTATEs, and the completion invariant (a count
over `run_attempts` on every status update) would run hidden inside every write; owner-role repairs and the
tamper tests would need a bypass (`session_replication_role` or dropping the trigger), a session-level setting
this codebase forbids (P6a); and it contradicts the stance already taken for immutability (D8, above: privileges
over triggers, behaviour visible in code). Revisit if a second writer of `runs.status` appears (M2/M3).
