CREATE TABLE IF NOT EXISTS "ncrs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"ncr_number" text NOT NULL,
	"revision_number" integer DEFAULT 0 NOT NULL,
	"material_kind" text NOT NULL,
	"mpn" text,
	"vendor_name" text,
	"iqc_task_id" uuid,
	"severity" text NOT NULL,
	"description" text NOT NULL,
	"due_date" date,
	"disposition" text,
	"disposition_notes" text,
	"disposition_approved_at" timestamp with time zone,
	"disposition_approved_by_name" text,
	"status" text DEFAULT 'open' NOT NULL,
	"issued_by_name" text NOT NULL,
	"closed_at" timestamp with time zone,
	"closed_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_ncrs_org_number" UNIQUE("org_id","ncr_number")
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS "capas" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"capa_number" text NOT NULL,
	"ncr_id" uuid,
	"title" text NOT NULL,
	"description" text NOT NULL,
	"root_cause" text,
	"immediate_correction" text,
	"action_plan" text,
	"verification_plan" text,
	"status" text DEFAULT 'open' NOT NULL,
	"owner_name" text,
	"target_date" date,
	"closed_at" timestamp with time zone,
	"closed_by_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_capas_org_number" UNIQUE("org_id","capa_number")
);
--> statement-breakpoint
ALTER TABLE "components" ADD COLUMN IF NOT EXISTS "msl" text;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "shelf_life_applicable" boolean DEFAULT false NOT NULL;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "shelf_life_duration" integer;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "shelf_life_unit" text;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "manufacturing_date" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN IF NOT EXISTS "expiry_date" timestamp with time zone;
--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD COLUMN IF NOT EXISTS "immediate_action_taken" text;
--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD COLUMN IF NOT EXISTS "disposition" text;
--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD COLUMN IF NOT EXISTS "resolution_remarks" text;
--> statement-breakpoint
ALTER TABLE "inward_lines" ADD COLUMN IF NOT EXISTS "cpn" text;
--> statement-breakpoint
ALTER TABLE "inward_lines" ADD COLUMN IF NOT EXISTS "msl" text;
--> statement-breakpoint
ALTER TABLE "inward_lines" ADD COLUMN IF NOT EXISTS "rohs_status" text;
--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN IF NOT EXISTS "document_matched" boolean DEFAULT true;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ncrs" ADD CONSTRAINT "ncrs_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "ncrs" ADD CONSTRAINT "ncrs_iqc_task_id_iqc_tasks_id_fk" FOREIGN KEY ("iqc_task_id") REFERENCES "public"."iqc_tasks"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "capas" ADD CONSTRAINT "capas_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
DO $$ BEGIN
 ALTER TABLE "capas" ADD CONSTRAINT "capas_ncr_id_ncrs_id_fk" FOREIGN KEY ("ncr_id") REFERENCES "public"."ncrs"("id") ON DELETE set null ON UPDATE no action;
EXCEPTION
 WHEN duplicate_object THEN null;
END $$;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ncrs_org_status" ON "ncrs" USING btree ("org_id","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ncrs_org_material" ON "ncrs" USING btree ("org_id","material_kind");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_ncrs_iqc_task" ON "ncrs" USING btree ("iqc_task_id");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_capas_org_status" ON "capas" USING btree ("org_id","status");
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "idx_capas_ncr_id" ON "capas" USING btree ("ncr_id");