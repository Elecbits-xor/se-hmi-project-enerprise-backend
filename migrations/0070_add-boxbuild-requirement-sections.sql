CREATE TABLE "boxbuild_sections" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"section" text NOT NULL,
	"board_index" integer,
	"handled_by" text NOT NULL,
	"data" jsonb NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boxbuild_sections_board_index_range" CHECK ("boxbuild_sections"."board_index" IS NULL OR "boxbuild_sections"."board_index" BETWEEN 1 AND 4)
);
--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD COLUMN "phase" text DEFAULT 'PROJECT_CREATED' NOT NULL;--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD COLUMN "requirements_submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "boxbuild_projects" ADD COLUMN "firmware_board_indexes" integer[] DEFAULT ARRAY[]::integer[] NOT NULL;--> statement-breakpoint
ALTER TABLE "boxbuild_sections" ADD CONSTRAINT "boxbuild_sections_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_sections" ADD CONSTRAINT "boxbuild_sections_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_boxbuild_sections_project_section_board" ON "boxbuild_sections" USING btree ("project_id","section","board_index") WHERE "boxbuild_sections"."board_index" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_boxbuild_sections_project_section" ON "boxbuild_sections" USING btree ("project_id","section") WHERE "boxbuild_sections"."board_index" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_sections_org" ON "boxbuild_sections" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_sections_project_section" ON "boxbuild_sections" USING btree ("project_id","section");