ALTER TYPE "public"."material_kind" ADD VALUE IF NOT EXISTS 'solder_paste';--> statement-breakpoint
CREATE TABLE "iqc_aql_plans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"standard" text,
	"inspection_level" text DEFAULT 'II' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"brackets" jsonb NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"effective_from" text NOT NULL,
	"effective_to" text,
	"notes" text,
	"created_by_membership_id" uuid,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_iqc_aql_plans_org_code" UNIQUE("org_id","code"),
	CONSTRAINT "uq_iqc_aql_plans_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "iqc_audit_logs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"event_type" text NOT NULL,
	"entity_type" text NOT NULL,
	"entity_id" text NOT NULL,
	"created_by_membership_id" uuid,
	"details" jsonb,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "iqc_checklists" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"material_kind" "material_kind" NOT NULL,
	"inspection_method" text DEFAULT 'sample_based' NOT NULL,
	"aql_plan_id" uuid,
	"version" integer DEFAULT 1 NOT NULL,
	"version_code" text NOT NULL,
	"items" jsonb NOT NULL,
	"item_count" integer DEFAULT 0 NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"published_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_iqc_checklists_org_version_code" UNIQUE("org_id","version_code"),
	CONSTRAINT "uq_iqc_checklists_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "iqc_failure_reasons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"reason" text NOT NULL,
	"material_kind" "material_kind" NOT NULL,
	"severity_class" text NOT NULL,
	"description" text,
	"photo_required" boolean DEFAULT true NOT NULL,
	"measurement_required" boolean DEFAULT false NOT NULL,
	"affected_unit_required" boolean DEFAULT true NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_iqc_failure_reasons_org_code" UNIQUE("org_id","code")
);
--> statement-breakpoint
CREATE TABLE "iqc_settings" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"mgr_approval" boolean DEFAULT true NOT NULL,
	"updated_by_membership_id" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "iqc_aql_plans" ADD CONSTRAINT "iqc_aql_plans_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_aql_plans" ADD CONSTRAINT "iqc_aql_plans_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_aql_plans" ADD CONSTRAINT "iqc_aql_plans_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_audit_logs" ADD CONSTRAINT "iqc_audit_logs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_audit_logs" ADD CONSTRAINT "iqc_audit_logs_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_checklists" ADD CONSTRAINT "iqc_checklists_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_checklists" ADD CONSTRAINT "iqc_checklists_aql_plan_id_iqc_aql_plans_id_fk" FOREIGN KEY ("aql_plan_id") REFERENCES "public"."iqc_aql_plans"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_checklists" ADD CONSTRAINT "iqc_checklists_published_by_membership_id_memberships_id_fk" FOREIGN KEY ("published_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_failure_reasons" ADD CONSTRAINT "iqc_failure_reasons_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_settings" ADD CONSTRAINT "iqc_settings_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "iqc_settings" ADD CONSTRAINT "iqc_settings_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_iqc_aql_plans_org" ON "iqc_aql_plans" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_iqc_audit_logs_org_created" ON "iqc_audit_logs" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_iqc_audit_logs_entity" ON "iqc_audit_logs" USING btree ("org_id","entity_type","entity_id");--> statement-breakpoint
CREATE INDEX "idx_iqc_checklists_org_mat" ON "iqc_checklists" USING btree ("org_id","material_kind");--> statement-breakpoint
CREATE INDEX "idx_iqc_checklists_aql_plan" ON "iqc_checklists" USING btree ("aql_plan_id");--> statement-breakpoint
CREATE INDEX "idx_iqc_failure_reasons_org_mat" ON "iqc_failure_reasons" USING btree ("org_id","material_kind");