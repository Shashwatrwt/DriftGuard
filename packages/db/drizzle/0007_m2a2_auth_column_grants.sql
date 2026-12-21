-- Custom migration (hand-written, M2 spec §3.2 "exact column lists are fixed in M2a (U8)", ADR 0015): narrows
-- driftguard_auth from table-level UPDATE to column-level UPDATE on the two tables where the observation
-- justifies it. Forward-only: migration 0006 is not edited.
--
-- Evidence (docs/results/m2a2-probes.md, probe U8, output in docs/results/m2a2-probes-run.txt): every SQL
-- statement the auth pool issued while all six exposed endpoints ran their success and failure paths,
-- including the sliding session refresh and the clean-up of an expired session, parsed per table:
--   auth_users     UPDATE sets only  email_verified, updated_at
--   auth_sessions  UPDATE sets only  expires_at, updated_at
--   auth_accounts  UPDATE: never issued by the six endpoints  -> left unchanged here (a §3.2 row; owner decision)
--   INSERT on all three written tables lists EVERY column of the table, so a column-level INSERT grant would
--   equal the table-level grant and narrow nothing -> INSERT stays table-level.
--   auth_verifications: not touched by the six endpoints at all -> left unchanged here (a §3.2 row; owner decision)
--
-- SELECT and DELETE are unchanged. SELECT ... FOR UPDATE needs UPDATE on at least one column, which remains.
-- Migration 0006 granted UPDATE at table level, so that grant is revoked first; a column grant alone would
-- leave the table-level one in force.

REVOKE UPDATE ON "auth_users" FROM driftguard_auth;--> statement-breakpoint
REVOKE UPDATE ON "auth_sessions" FROM driftguard_auth;--> statement-breakpoint
GRANT UPDATE ("email_verified", "updated_at") ON "auth_users" TO driftguard_auth;--> statement-breakpoint
GRANT UPDATE ("expires_at", "updated_at") ON "auth_sessions" TO driftguard_auth;
