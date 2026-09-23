CREATE TYPE "public"."packaging_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "packagings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"status" "packaging_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_packagings_code" UNIQUE("code"),
	CONSTRAINT "packagings_code_chk" CHECK ("packagings"."code" ~ '^pkg-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("packagings"."code") <= 52),
	CONSTRAINT "packagings_name_chk" CHECK (char_length("packagings"."name") BETWEEN 1 AND 60 AND "packagings"."name" = btrim("packagings"."name"))
);
--> statement-breakpoint
ALTER TABLE "packagings" ADD CONSTRAINT "packagings_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_packagings_name_lower" ON "packagings" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "idx_packagings_status" ON "packagings" USING btree ("status");