CREATE TYPE "public"."uom_category" AS ENUM('quantity', 'weight', 'length', 'area', 'volume', 'time', 'packaging', 'set', 'assembly', 'service');--> statement-breakpoint
CREATE TYPE "public"."uom_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "uoms" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"category" "uom_category" NOT NULL,
	"description" text,
	"status" "uom_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_uoms_org_code" UNIQUE("org_id","code"),
	CONSTRAINT "uq_uoms_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "uq_uoms_org_symbol" UNIQUE("org_id","symbol"),
	CONSTRAINT "uoms_code_chk" CHECK ("uoms"."code" ~ '^uom-[a-z0-9]+(-[a-z0-9]+)*$' AND char_length("uoms"."code") <= 52),
	CONSTRAINT "uoms_name_chk" CHECK (char_length("uoms"."name") BETWEEN 1 AND 60 AND "uoms"."name" = btrim("uoms"."name")),
	CONSTRAINT "uoms_symbol_chk" CHECK (char_length("uoms"."symbol") BETWEEN 1 AND 16 AND "uoms"."symbol" = btrim("uoms"."symbol"))
);
--> statement-breakpoint
ALTER TABLE "uoms" ADD CONSTRAINT "uoms_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uoms" ADD CONSTRAINT "uoms_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_uoms_org_name_lower" ON "uoms" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "idx_uoms_org_status" ON "uoms" USING btree ("org_id","status","category");