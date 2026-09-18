CREATE TABLE IF NOT EXISTS "iqc_tasks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"task_number" text NOT NULL,
	"grn_line_id" uuid NOT NULL,
	"checklist_id" uuid NOT NULL,
	"aql_plan_id" uuid,
	"inspection_method" text DEFAULT 'sample_based' NOT NULL,
	"sample_size" integer,
	"required_insp_qty" integer NOT NULL,
	"inspected_qty" integer DEFAULT 0 NOT NULL,
	"passed_qty" integer DEFAULT 0 NOT NULL,
	"failed_qty" integer DEFAULT 0 NOT NULL,
	"status" text DEFAULT 'awaiting_iqc' NOT NULL,
	"quality_hold" boolean DEFAULT true NOT NULL,
	"assigned_inspector_membership_id" uuid,
	"due_date" timestamp with time zone,
	"inspected_by_membership_id" uuid,
	"inspected_at" timestamp with time zone,
	"manager_approved_by_membership_id" uuid,
	"manager_approved_at" timestamp with time zone,
	"manager_notes" text,
	"reinspection_count" integer DEFAULT 0 NOT NULL,
	"reinspection_directive" text,
	"reinspection_history" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"parameter_results" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"defect_summary" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_iqc_tasks_org_task_number" UNIQUE("org_id", "task_number")
);
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_grn_line_id_grn_lines_id_fk" FOREIGN KEY ("grn_line_id") REFERENCES "public"."grn_lines"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_checklist_id_iqc_checklists_id_fk" FOREIGN KEY ("checklist_id") REFERENCES "public"."iqc_checklists"("id") ON DELETE restrict ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_aql_plan_id_iqc_aql_plans_id_fk" FOREIGN KEY ("aql_plan_id") REFERENCES "public"."iqc_aql_plans"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_assigned_inspector_fk" FOREIGN KEY ("assigned_inspector_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_inspected_by_fk" FOREIGN KEY ("inspected_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "iqc_tasks" ADD CONSTRAINT "iqc_tasks_manager_approved_by_fk" FOREIGN KEY ("manager_approved_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_iqc_tasks_org_status" ON "iqc_tasks" USING btree ("org_id","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_iqc_tasks_grn_line" ON "iqc_tasks" USING btree ("grn_line_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_iqc_tasks_org_created" ON "iqc_tasks" USING btree ("org_id","created_at");
