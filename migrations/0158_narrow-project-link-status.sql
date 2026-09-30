ALTER TABLE "project_links" ALTER COLUMN "status" SET DATA TYPE text;--> statement-breakpoint
ALTER TABLE "project_links" ALTER COLUMN "status" SET DEFAULT 'active'::text;--> statement-breakpoint
DROP TYPE "public"."project_link_status";--> statement-breakpoint
CREATE TYPE "public"."project_link_status" AS ENUM('active', 'cancelled');--> statement-breakpoint
ALTER TABLE "project_links" ALTER COLUMN "status" SET DEFAULT 'active'::"public"."project_link_status";--> statement-breakpoint
ALTER TABLE "project_links" ALTER COLUMN "status" SET DATA TYPE "public"."project_link_status" USING "status"::"public"."project_link_status";