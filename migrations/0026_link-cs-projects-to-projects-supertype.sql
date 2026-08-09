ALTER TABLE "cs_projects" DROP CONSTRAINT "cs_projects_org_id_organizations_id_fk";
--> statement-breakpoint
ALTER TABLE "cs_projects" ALTER COLUMN "id" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "cs_projects" ADD CONSTRAINT "cs_projects_project_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;