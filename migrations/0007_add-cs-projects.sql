CREATE TABLE "cs_projects" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"name" text NOT NULL,
	"boards_count" integer NOT NULL,
	"description" text,
	"preferred_payment_terms" smallint DEFAULT 100 NOT NULL,
	"certification" jsonb NOT NULL,
	"production" jsonb NOT NULL,
	"alternate" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "bom_files" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "cs_projects" ADD CONSTRAINT "cs_projects_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "cs_projects" ADD CONSTRAINT "cs_projects_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_cs_projects_org" ON "cs_projects" USING btree ("org_id");--> statement-breakpoint
ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_project_id_cs_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."cs_projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_bom_files_project" ON "bom_files" USING btree ("project_id");