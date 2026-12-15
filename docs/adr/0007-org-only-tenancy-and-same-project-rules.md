# ADR 0007: Org-only tenancy boundary and the same-project rule

Status: accepted (M1b-1: repository enforcement and tests; the audit query is M1b-2). Spec: `docs/M1_SPEC.md`
§8.5, D2, OQ8.

## Decision

The database guarantees isolation between **orgs** (composite keys, composite foreign keys, forced RLS). It does
**not** guarantee that rows of one org that belong together by project actually share a project. Three rules
cover that gap:

- **R1** a run's dataset is in the run's project.
- **R2** a run's agent version's agent is in the run's project.
- **R3** every case in a run's manifest belongs to the run's dataset.

`runs.createRun` checks all three before writing anything and throws `ProjectMismatchError` with the rule id; the
transaction has written nothing yet, and anything thrown later rolls back. Ids from another org are invisible
(RLS) and surface earlier as `NotFoundError`, which is the stronger layer winning (SP7).

## Why not put `project_id` in every key

Full structural enforcement would widen the primary and foreign keys and indexes on `run_attempts` and
`results`, the largest tables, to defend against same-org mixing, which is a data-quality risk and not a leak.
Revisit if projects get their own access control (a user allowed in project A but not B), at which point mixing
becomes a leak.

## Known limits

- A privileged role (owner, superuser) can still write a mismatched run. `db:audit` will report it and the
  characterisation test SP4 will document it, both in M1b-2. Until then the rules are enforced on write only.
- `orgs.slug` is globally unique, so creating an org with a taken slug reveals that the slug exists in some
  tenant (23505 is raised before RLS can hide it). Accepted: slugs are public-facing names; M2 decides how org
  creation is authorised.
- RLS protects against a missing filter, not against a caller passing the wrong `orgId` to `withTenant`;
  authorisation is M2.
