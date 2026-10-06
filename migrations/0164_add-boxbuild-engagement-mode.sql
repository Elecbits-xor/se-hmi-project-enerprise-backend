ALTER TABLE "boxbuild_projects" ADD COLUMN "engagement_mode" text;--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD COLUMN "sourcing_sections" text[] DEFAULT ARRAY[]::text[] NOT NULL;