ALTER TYPE "public"."project_type" ADD VALUE 'boxbuild';--> statement-breakpoint
CREATE TABLE "boxbuild_projects" (
	"id" uuid PRIMARY KEY NOT NULL,
	"org_id" uuid NOT NULL,
	"created_by_membership_id" uuid,
	"project_name" text NOT NULL,
	"description" text,
	"industry" text NOT NULL,
	"boards_count" integer NOT NULL,
	"total_units" integer NOT NULL,
	"production" jsonb NOT NULL,
	"preferred_payment_terms" smallint DEFAULT 100 NOT NULL,
	"estimated_timeline" text,
	"reference_links" text,
	"contact_person" text,
	"phone" text,
	"email" text,
	"nda_required" jsonb DEFAULT 'false'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_projects_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD CONSTRAINT "boxbuild_projects_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD CONSTRAINT "boxbuild_projects_project_fk" FOREIGN KEY ("id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_projects_org" ON "boxbuild_projects" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_projects_name_trgm" ON "boxbuild_projects" USING gin ("project_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_boxbuild_projects_description_trgm" ON "boxbuild_projects" USING gin ("description" gin_trgm_ops);