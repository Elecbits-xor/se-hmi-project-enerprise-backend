ALTER TABLE "projects" ADD COLUMN "shared_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "project_links" DROP COLUMN "shared_at";