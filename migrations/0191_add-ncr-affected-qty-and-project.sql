ALTER TABLE "ncrs" ADD COLUMN "affected_qty" integer;--> statement-breakpoint
ALTER TABLE "ncrs" ADD COLUMN "project_id" uuid;--> statement-breakpoint
ALTER TABLE "ncrs" ADD CONSTRAINT "ncrs_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_ncrs_project" ON "ncrs" USING btree ("project_id");