CREATE TYPE "public"."material_category_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TABLE "material_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"item_type" "material_item_type" NOT NULL,
	"description" text,
	"status" "material_category_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "material_categories_code_chk" CHECK ("material_categories"."code" ~ '^[A-Za-z0-9]{2,4}$'),
	CONSTRAINT "material_categories_name_chk" CHECK (char_length("material_categories"."name") BETWEEN 1 AND 60 AND "material_categories"."name" = btrim("material_categories"."name"))
);
--> statement-breakpoint
ALTER TABLE "material_categories" ADD CONSTRAINT "material_categories_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_categories" ADD CONSTRAINT "material_categories_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_material_categories_org_code_lower" ON "material_categories" USING btree ("org_id",lower("code"));--> statement-breakpoint
CREATE UNIQUE INDEX "uq_material_categories_org_name_lower" ON "material_categories" USING btree ("org_id",lower("name"));--> statement-breakpoint
CREATE INDEX "idx_material_categories_org_status_type" ON "material_categories" USING btree ("org_id","status","item_type");