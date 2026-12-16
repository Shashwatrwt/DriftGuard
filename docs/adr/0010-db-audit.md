# ADR 0010: `db:audit`, the read-only audit of what the database cannot enforce

Status: accepted (M1b-2a chunk a). Spec: `docs/M1_SPEC.md` §3.3, §7, §8.5, §8.6.

## Context

Two kinds of rule are not structural in the schema: the same-project rules R1-R3 (org-only tenancy, ADR 0007)
and the run-pinning invariants of §3.3 (a sealed manifest; content-bound hashes). The repository enforces them on
write, but a privileged role (owner, superuser) can write around the repository, and the app role can still
`INSERT` into `run_attempts`. Something has to detect that.

## Decision

`pnpm --filter @driftguard/db db:audit` (`src/audit/`) runs seven rules, read-only, and exits 0 (clean), 1
(violations) or 2 (misconfigured):

| Rule | Checks                                                                      |
| ---- | --------------------------------------------------------------------------- |
| R1   | `runs.project_id` = the project of the run's dataset                        |
| R2   | `runs.project_id` = the project of the agent of the run's agent version     |
| R3   | every attempt's case belongs to the run's dataset                           |
| P1   | `count(run_attempts) = planned_attempts`                                    |
| P2   | `count(distinct case) x repeats = planned_attempts`                         |
| P3   | `runs.suite_hash` = hash recomputed from `run_attempts JOIN cases` (SQL)    |
| P4   | `cases.content_hash` = hash recomputed from the stored content (TypeScript) |

- **It must see every tenant**, so it needs a role that bypasses RLS. It checks `rolsuper OR rolbypassrls` and
  **refuses to run otherwise** (exit 2): with forced RLS the app role would see zero rows and report a false
  "clean". It is not exported from the package: an application must never hold the owner role.
- **Read-only twice over**: every rule is a `SELECT`/`WITH` (a unit test checks the registry), and the whole
  audit runs in `BEGIN READ ONLY ... ROLLBACK`, so a write fails with 25006 (tested).
- **Output is ids and counts, never row content** (case input and agent output are untrusted, plaintext).
- **P3 in SQL, P4 in TypeScript.** The suite hash is a hash of a compact JSON list of hex ids, which SQL can build
  exactly (`DISTINCT` cases, `ORDER BY case_id COLLATE "C"`, `to_json(text)` escaping, hex SHA-256); a parity test
  compares it with core's `suiteHash()`. The case hash covers arbitrary jsonb, whose canonical form (UTF-16 key
  order, number formatting) is not reproducible in SQL, so P4 recomputes it with core's `caseContentHash()`.
  P3 alone cannot catch an edit of `cases.input` that leaves `content_hash` alone, because the suite hash is
  built from the stored `content_hash`; P4 is what catches it (spec RP4).
- **SP5 guard.** `TestDb.drop()` runs the audit after every integration test file and fails the file on any
  violation. A tamper-simulation file must declare `allowAuditViolations(reason)` (non-empty reason); `drop()`
  fails if the audit then finds nothing to allow, so a declaration cannot go stale.
- **SP6 coverage.** A catalog meta-test derives the tables with two or more foreign keys to distinct
  project-owned tables (`runs`, `run_attempts`) and requires each to have a rule in `PROJECT_RULE_TABLES`.

## Rejected alternatives

- **Triggers enforcing R1-R3 and the sealed manifest.** Per-row cost on the hottest write path, hidden
  behaviour, and a second place for rules that the repository already enforces (D8). The audit trades prevention
  for detection, with no write-path cost.
- **Pure-SQL audit including P4.** Needs a SQL re-implementation of canonical JSON that would have to be kept
  identical to core's; a drift between the two would silently weaken the check.
- **Running as the app role with a "no tenant" bypass.** Would need a policy that exposes all rows to the app
  role, which defeats RLS.

## Known limits

Not audited: `agent_versions.config_hash`, attempt `output`, completed runs' status columns (D8, accepted), and
`repeat_index` ranges. P4 scans every case (keyset-paged, 500 rows a page), which is linear in `cases`.
