# ADR 0019: bootstrap takes a per-database advisory lock; the test harness serialises across databases

Status: accepted (fix/test-stability). Extends ADR 0015 (roles, `db:bootstrap`); read its "one DriftGuard database per
cluster" update first. Numbered 0019 because `docs/M2_SPEC.md` (milestone table) reserves 0017 for M2b-2 (`withMember`,
route registry) and 0018 for M2c (only if the advisory-lock fallback is used). Evidence:
`docs/results/test-stability-bootstrap.txt`.

## Context

`bootstrap()` creates or re-asserts `driftguard_app` and `driftguard_auth`, which are cluster-wide roles. Two concurrent
runs failed with `XX000 tuple concurrently updated`, seen once when `migrations.test.ts` and `fk-index-policy.test.ts`
(two databases, one container) ran in parallel. Cause, from the PostgreSQL 17 source: `AlterRole` takes no lock on the
role. It updates the `pg_authid` tuple through `CatalogTupleUpdate` and `simple_heap_update`; if another transaction
updated the tuple first, `heap_update` waits for it to finish and returns `TM_Updated`, and the caller raises the error.
Advisory locks are scoped to one database: `SET_LOCKTAG_INT64` puts `MyDatabaseId` in the lock tag.

## Decisions

1. **`bootstrap()` starts its transaction with `pg_advisory_xact_lock(BOOTSTRAP_LOCK_KEY)`** (the ASCII bytes of
   "DGBOOT01", a positive int64), as the first statement. Two bootstraps of one database, including two deployment jobs,
   take turns. Transaction-scoped, so COMMIT, ROLLBACK or a dropped session releases it: there is no unlock to forget.
2. **`BEGIN ISOLATION LEVEL READ COMMITTED`.** Lock-then-read needs each statement to see what the bootstrap it waited for
   committed. Under a REPEATABLE READ server default the snapshot would be taken at the lock statement, the `EXISTS`
   check would miss a role committed meanwhile, and `CREATE ROLE` would fail with `23505`. This is PostgreSQL
   semantics, not covered by a race test (a test would have to drop cluster-wide roles).
3. **The test harness serialises across databases.** `TestDb.bootstrapAndMigrate()` and `TestDb.bootstrap({ serialise:
true })` hold a session advisory lock on the same key in the `postgres` maintenance database
   (`withClusterBootstrapLock`, `test/harness/bootstrap-lock.ts`), with `lock_timeout = 30s`. Test files run in
   parallel, each with its own database, on one cluster: the only place that shape exists.
4. **`bootstrap-concurrency.test.ts`** makes the overlap deterministic (a holder transaction pins the `pg_database`
   row, bootstrap A blocks mid-transaction, bootstrap B starts, the holder rolls back): (i) same database, raw
   `bootstrap()`: serialised; (ii) different databases, raw `bootstrap()`: **still fails** with `tuple concurrently
updated`, pinned so that nobody removes the harness lock believing `bootstrap()` covers it; (iii) different
   databases through the harness: serialised. Every session carries a per-scenario `application_name`; teardown cancels,
   then terminates, anything left by name.

## Rejected alternatives

- **Retry on `tuple concurrently updated`.** Hides the race, and a retry can lose to the same race again.
- **A cluster-wide lock inside `bootstrap()`** through a second connection to a lock database. Covers every caller, but
  adds a connection, an option, and an assumption that the admin role can connect to that database (not guaranteed on
  managed PostgreSQL).
- **`LOCK TABLE pg_authid`.** Needs superuser, and blocks every login on the cluster while held.
- **The lock only in the test harness.** Leaves two real deployment jobs unprotected.

## Consequences and what is not established

- Two DriftGuard databases on one cluster are not a supported deployment (ADR 0015, "one DriftGuard database per
  cluster"): a concurrent bootstrap of the second is **not** protected, and a sequential one overwrites the first's role
  passwords.
- No `lock_timeout` in `bootstrap()`: a hung bootstrap makes the next wait. The harness lock has one.
- Not tried: a deployment whose server default isolation level is not READ COMMITTED (the explicit `BEGIN` makes it
  irrelevant by construction, but no test sets the server default).
