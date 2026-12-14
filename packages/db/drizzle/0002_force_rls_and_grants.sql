-- Custom migration (hand-written, spec §6 / D20): FORCE ROW LEVEL SECURITY and the app role's grants.
-- Requires the role created by `db:bootstrap` (driftguard_app); this fails with "role does not exist"
-- if bootstrap has not run against this cluster.
--
-- 1. FORCE: without it the table OWNER bypasses RLS (V2). Superusers and BYPASSRLS roles still bypass
--    it, which is why driftguard_app is NOSUPERUSER NOBYPASSRLS and owns nothing.

ALTER TABLE "orgs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "projects" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "datasets" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "cases" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agents" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_versions" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "runs" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "run_attempts" FORCE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "results" FORCE ROW LEVEL SECURITY;--> statement-breakpoint

-- 2. Grants (spec §6 privilege matrix, r4). The app role gets NO DELETE, TRUNCATE, REFERENCES or TRIGGER,
--    and NO table-level UPDATE: every UPDATE is column-level, so id, org_id, slug and all content/manifest
--    columns are immutable to the app role (D8). TRUNCATE is not subject to RLS (V4), hence never granted.
--
--    SELECT, INSERT are also granted by ALTER DEFAULT PRIVILEGES in db:bootstrap (spec V12). They are
--    repeated here on purpose: default privileges are per database and per creating role, so granting
--    explicitly keeps this migration correct even if bootstrap ran against a different database.
--    The privilege-matrix test compares the final state to the snapshot derived from the spec.

GRANT SELECT, INSERT ON "orgs" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "projects" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "datasets" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "cases" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "agents" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "agent_versions" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "runs" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "run_attempts" TO driftguard_app;--> statement-breakpoint
GRANT SELECT, INSERT ON "results" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("name") ON "orgs" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("name", "gate_policy", "archived_at") ON "projects" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("name", "description", "archived_at") ON "datasets" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("retired_at") ON "cases" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("name", "description") ON "agents" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("status", "error", "started_at", "finished_at") ON "runs" TO driftguard_app;--> statement-breakpoint
GRANT UPDATE ("status", "error_kind", "error_message", "tries", "output", "resolved_model", "latency_ms", "input_tokens", "output_tokens", "cost_usd", "started_at", "finished_at") ON "run_attempts" TO driftguard_app;
