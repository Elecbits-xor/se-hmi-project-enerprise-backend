CREATE TYPE "public"."project_type" AS ENUM('component_sourcing');--> statement-breakpoint
CREATE TABLE "gerber_files" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"project_id" uuid,
	"uploaded_by_membership_id" uuid,
	"filename" text NOT NULL,
	"filetype" text NOT NULL,
	"filelocation" text NOT NULL,
	"filekey" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "gerber_files_filekey_unique" UNIQUE("filekey")
);
--> statement-breakpoint
CREATE TABLE "assembly_projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"name" text NOT NULL,
	"description" text,
	"boards_count" integer NOT NULL,
	"build_type" text,
	"assembled_pcb_delivery_lead_time" text,
	"component_and_bom_details" jsonb NOT NULL,
	"assembly_configuration" jsonb NOT NULL,
	"testing_quality_and_inspection" jsonb NOT NULL,
	"packaging_and_logistics" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"type" "project_type" NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_projects_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
ALTER TABLE "gerber_files" ADD CONSTRAINT "gerber_files_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gerber_files" ADD CONSTRAINT "gerber_files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gerber_files" ADD CONSTRAINT "gerber_files_uploaded_by_membership_id_memberships_id_fk" FOREIGN KEY ("uploaded_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_projects" ADD CONSTRAINT "assembly_projects_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "assembly_projects" ADD CONSTRAINT "assembly_projects_project_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "projects" ADD CONSTRAINT "projects_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_gerber_files_org" ON "gerber_files" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_gerber_files_project" ON "gerber_files" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_assembly_projects_org" ON "assembly_projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_assembly_projects_name_trgm" ON "assembly_projects" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_assembly_projects_description_trgm" ON "assembly_projects" USING gin ("description" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_projects_org" ON "projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_projects_org_type" ON "projects" USING btree ("org_id","type");