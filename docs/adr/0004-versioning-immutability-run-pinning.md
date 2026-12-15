# ADR 0004: Versioning, immutability and run pinning

Status: accepted (M1b-1; the audit half arrives in M1b-2). Spec: `docs/M1_SPEC.md` §3.3, D4, D8, D19.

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
  repository forbids it. The audit that recomputes `suite_hash` and counts attempts (`db:audit`, SP4–SP6,
  RP4–RP5) is M1b-2: until it lands, tampering by a privileged role is not detected.
- Concurrent creation of different agent configs can race for the same version number; the loser gets
  `ConflictError` and retries.
