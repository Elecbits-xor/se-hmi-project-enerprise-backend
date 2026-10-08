ALTER TABLE "cs_projects" RENAME TO "sourcing_projects";--> statement-breakpoint
ALTER TABLE "sourcing_projects" DROP CONSTRAINT "cs_projects_created_by_membership_id_memberships_id_fk";
--> statement-breakpoint
ALTER TABLE "sourcing_projects" DROP CONSTRAINT "cs_projects_project_fk";
--> statement-breakpoint
DROP INDEX "idx_cs_projects_org";--> statement-breakpoint
DROP INDEX "idx_cs_projects_name_trgm";--> statement-breakpoint
DROP INDEX "idx_cs_projects_description_trgm";--> statement-breakpoint
ALTER TABLE "sourcing_projects" ADD CONSTRAINT "sourcing_projects_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sourcing_projects" ADD CONSTRAINT "sourcing_projects_project_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_sourcing_projects_org" ON "sourcing_projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_sourcing_projects_name_trgm" ON "sourcing_projects" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_sourcing_projects_description_trgm" ON "sourcing_projects" USING gin ("description" gin_trgm_ops);