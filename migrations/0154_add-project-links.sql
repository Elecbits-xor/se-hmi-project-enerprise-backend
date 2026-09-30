CREATE TYPE "public"."project_link_status" AS ENUM('active', 'stale', 'superseded', 'cancelled');--> statement-breakpoint
CREATE TABLE "project_links" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"origin_project_id" uuid NOT NULL,
	"origin_org_id" uuid NOT NULL,
	"copy_project_id" uuid NOT NULL,
	"copy_org_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"status" "project_link_status" DEFAULT 'active' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_project_links_origin_copy_org" UNIQUE("origin_project_id","copy_org_id")
);
--> statement-breakpoint
ALTER TABLE "project_links" ADD CONSTRAINT "project_links_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_links" ADD CONSTRAINT "project_links_origin_fk" FOREIGN KEY ("origin_project_id","origin_org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_links" ADD CONSTRAINT "project_links_copy_fk" FOREIGN KEY ("copy_project_id","copy_org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_project_links_origin" ON "project_links" USING btree ("origin_project_id");--> statement-breakpoint
CREATE INDEX "idx_project_links_copy" ON "project_links" USING btree ("copy_project_id");--> statement-breakpoint
CREATE INDEX "idx_project_links_copy_org" ON "project_links" USING btree ("copy_org_id");