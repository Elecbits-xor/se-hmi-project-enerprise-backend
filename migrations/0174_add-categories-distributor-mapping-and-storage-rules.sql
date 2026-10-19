CREATE TYPE "public"."distributor_category_source" AS ENUM('digikey', 'mouser');--> statement-breakpoint
CREATE TYPE "public"."storage_rule_mode" AS ENUM('only', 'any');--> statement-breakpoint
ALTER TYPE "public"."material_item_type" ADD VALUE 'assembly';--> statement-breakpoint
ALTER TYPE "public"."material_item_type" ADD VALUE 'mechanical';--> statement-breakpoint
ALTER TYPE "public"."material_item_type" ADD VALUE 'consumable';--> statement-breakpoint
ALTER TYPE "public"."material_item_type" ADD VALUE 'packing_material';--> statement-breakpoint
CREATE TABLE "distributor_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source" "distributor_category_source" NOT NULL,
	"external_id" text,
	"name" text NOT NULL,
	"parent_id" uuid,
	"material_category_id" uuid,
	"needs_review" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "storage_category_rule_items" (
	"rule_id" uuid NOT NULL,
	"category_id" uuid NOT NULL,
	CONSTRAINT "storage_category_rule_items_rule_id_category_id_pk" PRIMARY KEY("rule_id","category_id")
);
--> statement-breakpoint
CREATE TABLE "storage_category_rules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"zone_id" uuid,
	"aisle_id" uuid,
	"rack_id" uuid,
	"shelf_id" uuid,
	"bin_id" uuid,
	"mode" "storage_rule_mode" NOT NULL,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_storage_category_rules_zone" UNIQUE("zone_id"),
	CONSTRAINT "uq_storage_category_rules_aisle" UNIQUE("aisle_id"),
	CONSTRAINT "uq_storage_category_rules_rack" UNIQUE("rack_id"),
	CONSTRAINT "uq_storage_category_rules_shelf" UNIQUE("shelf_id"),
	CONSTRAINT "uq_storage_category_rules_bin" UNIQUE("bin_id"),
	CONSTRAINT "storage_category_rules_one_target_chk" CHECK (num_nonnulls("storage_category_rules"."zone_id", "storage_category_rules"."aisle_id", "storage_category_rules"."rack_id", "storage_category_rules"."shelf_id", "storage_category_rules"."bin_id") = 1)
);
--> statement-breakpoint
DROP INDEX "uq_material_categories_org_code_lower";--> statement-breakpoint
DROP INDEX "uq_material_categories_org_name_lower";--> statement-breakpoint
ALTER TABLE "material_categories" ALTER COLUMN "org_id" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "components" ADD COLUMN "distributor_category_id" uuid;--> statement-breakpoint
ALTER TABLE "distributor_categories" ADD CONSTRAINT "distributor_categories_parent_id_distributor_categories_id_fk" FOREIGN KEY ("parent_id") REFERENCES "public"."distributor_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "distributor_categories" ADD CONSTRAINT "distributor_categories_material_category_id_material_categories_id_fk" FOREIGN KEY ("material_category_id") REFERENCES "public"."material_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rule_items" ADD CONSTRAINT "storage_category_rule_items_rule_id_storage_category_rules_id_fk" FOREIGN KEY ("rule_id") REFERENCES "public"."storage_category_rules"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rule_items" ADD CONSTRAINT "storage_category_rule_items_category_id_material_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."material_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_zone_fk" FOREIGN KEY ("zone_id","org_id") REFERENCES "public"."zones"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_aisle_fk" FOREIGN KEY ("aisle_id","org_id") REFERENCES "public"."aisles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_rack_fk" FOREIGN KEY ("rack_id","org_id") REFERENCES "public"."racks"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_shelf_fk" FOREIGN KEY ("shelf_id","org_id") REFERENCES "public"."shelves"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "storage_category_rules" ADD CONSTRAINT "storage_category_rules_bin_fk" FOREIGN KEY ("bin_id","org_id") REFERENCES "public"."bins"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_distributor_categories_external" ON "distributor_categories" USING btree ("source","external_id") WHERE "distributor_categories"."external_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_distributor_categories_mouser_name" ON "distributor_categories" USING btree (lower("name")) WHERE "distributor_categories"."source" = 'mouser';--> statement-breakpoint
CREATE INDEX "idx_distributor_categories_parent" ON "distributor_categories" USING btree ("parent_id");--> statement-breakpoint
CREATE INDEX "idx_storage_category_rule_items_category" ON "storage_category_rule_items" USING btree ("category_id");--> statement-breakpoint
CREATE INDEX "idx_storage_category_rules_org_warehouse" ON "storage_category_rules" USING btree ("org_id","warehouse_id");--> statement-breakpoint
ALTER TABLE "components" ADD CONSTRAINT "components_distributor_category_id_distributor_categories_id_fk" FOREIGN KEY ("distributor_category_id") REFERENCES "public"."distributor_categories"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_material_categories_shared_code_lower" ON "material_categories" USING btree (lower("code")) WHERE "material_categories"."org_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_material_categories_shared_name_lower" ON "material_categories" USING btree (lower("name")) WHERE "material_categories"."org_id" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_material_categories_org_code_lower" ON "material_categories" USING btree ("org_id",lower("code")) WHERE "material_categories"."org_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_material_categories_org_name_lower" ON "material_categories" USING btree ("org_id",lower("name")) WHERE "material_categories"."org_id" IS NOT NULL;