CREATE TYPE "public"."msl_level_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "global_msl_levels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"floor_life" text NOT NULL,
	"description" text,
	"status" "msl_level_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_global_msl_levels_code" UNIQUE("code"),
	CONSTRAINT "global_msl_levels_code_chk" CHECK ("global_msl_levels"."code" ~ '^msl-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("global_msl_levels"."code") <= 32),
	CONSTRAINT "global_msl_levels_name_chk" CHECK (char_length("global_msl_levels"."name") BETWEEN 1 AND 40 AND "global_msl_levels"."name" = btrim("global_msl_levels"."name")),
	CONSTRAINT "global_msl_levels_floor_life_chk" CHECK (char_length("global_msl_levels"."floor_life") BETWEEN 1 AND 120 AND "global_msl_levels"."floor_life" = btrim("global_msl_levels"."floor_life"))
);
--> statement-breakpoint
ALTER TABLE "components" ADD COLUMN "msl_raw" text;--> statement-breakpoint
ALTER TABLE "components" ADD COLUMN "msl_level_id" uuid;--> statement-breakpoint
ALTER TABLE "global_msl_levels" ADD CONSTRAINT "global_msl_levels_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_global_msl_levels_name_lower" ON "global_msl_levels" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "idx_global_msl_levels_status" ON "global_msl_levels" USING btree ("status");--> statement-breakpoint
ALTER TABLE "components" ADD CONSTRAINT "components_msl_level_id_global_msl_levels_id_fk" FOREIGN KEY ("msl_level_id") REFERENCES "public"."global_msl_levels"("id") ON DELETE restrict ON UPDATE no action;