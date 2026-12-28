# M2c-2 probes

Raw output is kept next to this file. A probe is not a red-first test: it checks a fact about existing schema and grants.

## U7, lock half: `SELECT ... FOR NO KEY UPDATE` on the org row, as the app role

Raw: `m2c2-probe-u7-run1.txt` (test file `packages/db/test/integration/u7-org-lock-probe.test.ts`, one run, 5/5 passed).
Prediction (written before the run, in the plan, section 8): all five hold.

| # | Probe | Result (observed) |
|---|---|---|
| 1 | app role, `app.org_id = A`: `SELECT id FROM orgs WHERE id = A FOR NO KEY UPDATE` | returns the row. The `UPDATE (name)` column grant plus the tenant policy are enough |
| 2 | same session, org B's id | 0 rows. Control: the owner role sees B's row. The lock is inside RLS: an org A transaction cannot lock org B |
| 3 | holder holds the lock, second session `... NOWAIT` | `55P03`; succeeds once the holder ended |
| 4 | second session waits (`lock_timeout` 10 s) | owner role: `pg_blocking_pids(waiter) = [holder]` (the poll used the owner role and saw the holder; nothing in this run needed `pg_read_all_stats`); app-role poll: `wait_event_type = 'Lock'`; still pending after 150 ms; proceeds after the holder's COMMIT |
| 5 | while A is locked | project insert (A), audit insert (A) and `FOR NO KEY UPDATE` on B complete within 2 s each; `UPDATE orgs SET name` on A blocks behind the holder (`pg_blocking_pids` contains the holder), then completes after COMMIT |

Consequences for the design: the advisory-lock fallback (spec section 4.4, ADR 0018) is **not needed**; the org rename contends with member mutations of the same org (documented, not measured for latency).

Not established by this probe: behaviour with two separate Node processes (the lock is a database lock; argued, not tested), behaviour under load, and the PostgreSQL server minor version of the test container (the project targets PostgreSQL 17; the version string was not queried in this run).
