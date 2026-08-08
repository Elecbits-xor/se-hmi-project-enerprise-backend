ALTER TABLE "bom_files" DROP CONSTRAINT "bom_files_project_id_cs_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "bom_line_items" DROP CONSTRAINT "bom_line_items_project_id_cs_projects_id_fk";
--> statement-breakpoint
ALTER TABLE "bom_files" ADD CONSTRAINT "bom_files_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bom_line_items" ADD CONSTRAINT "bom_line_items_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;