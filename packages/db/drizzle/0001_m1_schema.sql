CREATE TABLE "agent_versions" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"agent_id" uuid NOT NULL,
	"version" integer NOT NULL,
	"config" jsonb NOT NULL,
	"config_hash" text NOT NULL,
	"git_sha" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agent_versions_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "agent_versions_org_agent_version_unique" UNIQUE("org_id","agent_id","version"),
	CONSTRAINT "agent_versions_org_agent_config_hash_unique" UNIQUE("org_id","agent_id","config_hash"),
	CONSTRAINT "agent_versions_version_check" CHECK ("agent_versions"."version" >= 1)
);
--> statement-breakpoint
ALTER TABLE "agent_versions" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "agents" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "agents_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "agents_org_project_name_unique" UNIQUE("org_id","project_id","name")
);
--> statement-breakpoint
ALTER TABLE "agents" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "cases" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"key" text NOT NULL,
	"revision" integer NOT NULL,
	"input" jsonb NOT NULL,
	"expected" jsonb,
	"checks" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"gate_mode" text DEFAULT 'statistical' NOT NULL,
	"tags" text[] DEFAULT '{}'::text[] NOT NULL,
	"content_hash" text NOT NULL,
	"retired_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "cases_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "cases_org_dataset_key_revision_unique" UNIQUE("org_id","dataset_id","key","revision"),
	CONSTRAINT "cases_revision_check" CHECK ("cases"."revision" >= 1),
	CONSTRAINT "cases_gate_mode_check" CHECK ("cases"."gate_mode" IN ('statistical', 'hard')),
	CONSTRAINT "cases_input_size_check" CHECK (octet_length("cases"."input"::text) <= 1048576)
);
--> statement-breakpoint
ALTER TABLE "cases" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "datasets" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "datasets_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "datasets_org_project_name_unique" UNIQUE("org_id","project_id","name")
);
--> statement-breakpoint
ALTER TABLE "datasets" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "orgs" (
	"id" uuid PRIMARY KEY NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "orgs_slug_unique" UNIQUE("slug")
);
--> statement-breakpoint
ALTER TABLE "orgs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "projects" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"slug" text NOT NULL,
	"name" text NOT NULL,
	"gate_policy" jsonb NOT NULL,
	"archived_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "projects_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "projects_org_slug_unique" UNIQUE("org_id","slug")
);
--> statement-breakpoint
ALTER TABLE "projects" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "results" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"attempt_id" uuid NOT NULL,
	"scorer_kind" text DEFAULT 'check' NOT NULL,
	"check_name" text NOT NULL,
	"status" text NOT NULL,
	"score" double precision,
	"passed" boolean,
	"details" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "results_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "results_scorer_kind_check" CHECK ("results"."scorer_kind" IN ('check')),
	CONSTRAINT "results_status_check" CHECK ("results"."status" IN ('ok', 'error')),
	CONSTRAINT "results_score_range_check" CHECK ("results"."score" BETWEEN 0 AND 1),
	CONSTRAINT "results_status_score_check" CHECK (("results"."status" = 'ok') = ("results"."score" IS NOT NULL)),
	CONSTRAINT "results_details_size_check" CHECK (octet_length("results"."details"::text) <= 1048576)
);
--> statement-breakpoint
ALTER TABLE "results" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "run_attempts" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"case_id" uuid NOT NULL,
	"repeat_index" smallint NOT NULL,
	"status" text NOT NULL,
	"error_kind" text,
	"error_message" text,
	"tries" smallint DEFAULT 0 NOT NULL,
	"output" jsonb,
	"resolved_model" text,
	"latency_ms" integer,
	"input_tokens" integer,
	"output_tokens" integer,
	"cost_usd" numeric(12, 6),
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "run_attempts_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "run_attempts_org_run_case_repeat_unique" UNIQUE("org_id","run_id","case_id","repeat_index"),
	CONSTRAINT "run_attempts_repeat_index_check" CHECK ("run_attempts"."repeat_index" >= 0),
	CONSTRAINT "run_attempts_status_check" CHECK ("run_attempts"."status" IN ('queued', 'running', 'succeeded', 'errored', 'canceled')),
	CONSTRAINT "run_attempts_error_kind_check" CHECK ("run_attempts"."error_kind" IN ('agent', 'infra')),
	CONSTRAINT "run_attempts_output_size_check" CHECK (octet_length("run_attempts"."output"::text) <= 1048576)
);
--> statement-breakpoint
ALTER TABLE "run_attempts" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
CREATE TABLE "runs" (
	"org_id" uuid NOT NULL,
	"id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"dataset_id" uuid NOT NULL,
	"agent_version_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"repeats" smallint NOT NULL,
	"suite_hash" text NOT NULL,
	"planned_attempts" integer NOT NULL,
	"engine_version" text NOT NULL,
	"status" text NOT NULL,
	"trigger" text NOT NULL,
	"git_sha" text,
	"git_ref" text,
	"pr_number" integer,
	"created_by" text,
	"idempotency_key" text,
	"request_hash" text,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "runs_org_id_id_pk" PRIMARY KEY("org_id","id"),
	CONSTRAINT "runs_mode_check" CHECK ("runs"."mode" IN ('live', 'replay')),
	CONSTRAINT "runs_repeats_check" CHECK ("runs"."repeats" >= 1),
	CONSTRAINT "runs_status_check" CHECK ("runs"."status" IN ('queued', 'running', 'completed', 'failed', 'canceled')),
	CONSTRAINT "runs_trigger_check" CHECK ("runs"."trigger" IN ('manual', 'ci', 'schedule'))
);
--> statement-breakpoint
ALTER TABLE "runs" ENABLE ROW LEVEL SECURITY;--> statement-breakpoint
ALTER TABLE "agent_versions" ADD CONSTRAINT "agent_versions_org_id_agent_id_agents_org_id_id_fk" FOREIGN KEY ("org_id","agent_id") REFERENCES "public"."agents"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "agents" ADD CONSTRAINT "agents_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cases" ADD CONSTRAINT "cases_org_id_dataset_id_datasets_org_id_id_fk" FOREIGN KEY ("org_id","dataset_id") REFERENCES "public"."datasets"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "datasets" ADD CONSTRAINT "datasets_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_org_id_orgs_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."orgs"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "results" ADD CONSTRAINT "results_org_id_attempt_id_run_attempts_org_id_id_fk" FOREIGN KEY ("org_id","attempt_id") REFERENCES "public"."run_attempts"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_attempts" ADD CONSTRAINT "run_attempts_org_id_run_id_runs_org_id_id_fk" FOREIGN KEY ("org_id","run_id") REFERENCES "public"."runs"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "run_attempts" ADD CONSTRAINT "run_attempts_org_id_case_id_cases_org_id_id_fk" FOREIGN KEY ("org_id","case_id") REFERENCES "public"."cases"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_org_id_project_id_projects_org_id_id_fk" FOREIGN KEY ("org_id","project_id") REFERENCES "public"."projects"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_org_id_dataset_id_datasets_org_id_id_fk" FOREIGN KEY ("org_id","dataset_id") REFERENCES "public"."datasets"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "runs" ADD CONSTRAINT "runs_org_id_agent_version_id_agent_versions_org_id_id_fk" FOREIGN KEY ("org_id","agent_version_id") REFERENCES "public"."agent_versions"("org_id","id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "results_org_attempt_check_unique" ON "results" USING btree ("org_id","attempt_id","check_name") WHERE "results"."scorer_kind" = 'check';--> statement-breakpoint
CREATE INDEX "run_attempts_run_status_idx" ON "run_attempts" USING btree ("org_id","run_id","status");--> statement-breakpoint
CREATE INDEX "run_attempts_case_run_idx" ON "run_attempts" USING btree ("org_id","case_id","run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "runs_org_idempotency_key_unique" ON "runs" USING btree ("org_id","idempotency_key") WHERE "runs"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "runs_list_idx" ON "runs" USING btree ("org_id","project_id","created_at" DESC NULLS LAST,"id" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "runs_baseline_idx" ON "runs" USING btree ("org_id","project_id","agent_version_id","suite_hash","finished_at" DESC NULLS LAST) WHERE "runs"."status" = 'completed';--> statement-breakpoint
CREATE INDEX "runs_pr_idx" ON "runs" USING btree ("org_id","project_id","pr_number","created_at" DESC NULLS LAST) WHERE "runs"."pr_number" IS NOT NULL;--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agent_versions" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "agents" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "cases" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "datasets" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "orgs" AS PERMISSIVE FOR ALL TO public USING (id = app_current_org()) WITH CHECK (id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "projects" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "results" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "run_attempts" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());--> statement-breakpoint
CREATE POLICY "tenant_isolation" ON "runs" AS PERMISSIVE FOR ALL TO public USING (org_id = app_current_org()) WITH CHECK (org_id = app_current_org());