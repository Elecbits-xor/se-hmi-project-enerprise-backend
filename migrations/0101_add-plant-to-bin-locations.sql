CREATE TYPE "public"."org_code_sequence_kind" AS ENUM('plant', 'warehouse', 'zone', 'aisle', 'rack', 'shelf', 'bin');--> statement-breakpoint
CREATE TYPE "public"."plant_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."storage_location_status" AS ENUM('active', 'disabled');--> statement-breakpoint
CREATE TYPE "public"."warehouse_status" AS ENUM('active', 'disabled');--> statement-breakpoint
ALTER TYPE "public"."address_type" ADD VALUE 'facility';--> statement-breakpoint
CREATE TABLE "plants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"plant_code" text NOT NULL,
	"plant_code_key" text NOT NULL,
	"name" text NOT NULL,
	"address_id" uuid,
	"timezone" text,
	"manager_membership_id" uuid,
	"status" "plant_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_plants_org_code" UNIQUE("org_id","plant_code_key"),
	CONSTRAINT "uq_plants_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "warehouses" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"plant_id" uuid,
	"warehouse_code" text NOT NULL,
	"warehouse_code_key" text NOT NULL,
	"name" text NOT NULL,
	"address_id" uuid,
	"manager_membership_id" uuid,
	"status" "warehouse_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_warehouses_org_code" UNIQUE("org_id","warehouse_code_key"),
	CONSTRAINT "uq_warehouses_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "org_code_sequences" (
	"org_id" uuid NOT NULL,
	"kind" "org_code_sequence_kind" NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "org_code_sequences_org_id_kind_pk" PRIMARY KEY("org_id","kind")
);
--> statement-breakpoint
CREATE TABLE "aisles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"zone_id" uuid,
	"aisle_code" text NOT NULL,
	"aisle_code_key" text NOT NULL,
	"name" text NOT NULL,
	"traversal_sequence" integer,
	"status" "storage_location_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_aisles_org_code" UNIQUE("org_id","aisle_code_key"),
	CONSTRAINT "uq_aisles_id_org" UNIQUE("id","org_id")
);
--> statement-breakpoint
CREATE TABLE "bins" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"shelf_id" uuid,
	"rack_id" uuid,
	"aisle_id" uuid,
	"zone_id" uuid,
	"bin_code" text NOT NULL,
	"bin_code_key" text NOT NULL,
	"name" text NOT NULL,
	"length_mm" integer,
	"width_mm" integer,
	"height_mm" integer,
	"allows_mixed_items" boolean DEFAULT false NOT NULL,
	"status" "storage_location_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_bins_org_code" UNIQUE("org_id","bin_code_key"),
	CONSTRAINT "uq_bins_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "bins_one_parent_chk" CHECK (num_nonnulls("bins"."shelf_id", "bins"."rack_id", "bins"."aisle_id", "bins"."zone_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "racks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"aisle_id" uuid,
	"zone_id" uuid,
	"rack_code" text NOT NULL,
	"rack_code_key" text NOT NULL,
	"name" text NOT NULL,
	"max_load_kg" numeric(10, 2),
	"status" "storage_location_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_racks_org_code" UNIQUE("org_id","rack_code_key"),
	CONSTRAINT "uq_racks_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "racks_one_parent_chk" CHECK (num_nonnulls("racks"."aisle_id", "racks"."zone_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "shelves" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"rack_id" uuid,
	"aisle_id" uuid,
	"zone_id" uuid,
	"shelf_code" text NOT NULL,
	"shelf_code_key" text NOT NULL,
	"name" text NOT NULL,
	"level_number" integer,
	"height_from_floor_mm" integer,
	"max_load_kg" numeric(10, 2),
	"status" "storage_location_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_shelves_org_code" UNIQUE("org_id","shelf_code_key"),
	CONSTRAINT "uq_shelves_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "shelves_one_parent_chk" CHECK (num_nonnulls("shelves"."rack_id", "shelves"."aisle_id", "shelves"."zone_id") <= 1)
);
--> statement-breakpoint
CREATE TABLE "zones" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"zone_code" text NOT NULL,
	"zone_code_key" text NOT NULL,
	"name" text NOT NULL,
	"is_esd_protected" boolean DEFAULT false NOT NULL,
	"min_temperature_c" numeric(5, 2),
	"max_temperature_c" numeric(5, 2),
	"max_relative_humidity_percent" numeric(5, 2),
	"status" "storage_location_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_zones_org_code" UNIQUE("org_id","zone_code_key"),
	CONSTRAINT "uq_zones_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "zones_temperature_band_chk" CHECK ("zones"."min_temperature_c" is null or "zones"."max_temperature_c" is null or "zones"."min_temperature_c" <= "zones"."max_temperature_c")
);
--> statement-breakpoint
ALTER TABLE "plants" ADD CONSTRAINT "plants_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plants" ADD CONSTRAINT "plants_address_id_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."addresses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plants" ADD CONSTRAINT "plants_manager_membership_id_memberships_id_fk" FOREIGN KEY ("manager_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "plants" ADD CONSTRAINT "plants_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_address_id_addresses_id_fk" FOREIGN KEY ("address_id") REFERENCES "public"."addresses"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_manager_membership_id_memberships_id_fk" FOREIGN KEY ("manager_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "warehouses" ADD CONSTRAINT "warehouses_plant_fk" FOREIGN KEY ("plant_id","org_id") REFERENCES "public"."plants"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "org_code_sequences" ADD CONSTRAINT "org_code_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aisles" ADD CONSTRAINT "aisles_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aisles" ADD CONSTRAINT "aisles_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aisles" ADD CONSTRAINT "aisles_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "aisles" ADD CONSTRAINT "aisles_zone_fk" FOREIGN KEY ("zone_id","org_id") REFERENCES "public"."zones"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_shelf_fk" FOREIGN KEY ("shelf_id","org_id") REFERENCES "public"."shelves"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_rack_fk" FOREIGN KEY ("rack_id","org_id") REFERENCES "public"."racks"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_aisle_fk" FOREIGN KEY ("aisle_id","org_id") REFERENCES "public"."aisles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bins" ADD CONSTRAINT "bins_zone_fk" FOREIGN KEY ("zone_id","org_id") REFERENCES "public"."zones"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "racks" ADD CONSTRAINT "racks_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "racks" ADD CONSTRAINT "racks_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "racks" ADD CONSTRAINT "racks_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "racks" ADD CONSTRAINT "racks_aisle_fk" FOREIGN KEY ("aisle_id","org_id") REFERENCES "public"."aisles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "racks" ADD CONSTRAINT "racks_zone_fk" FOREIGN KEY ("zone_id","org_id") REFERENCES "public"."zones"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_rack_fk" FOREIGN KEY ("rack_id","org_id") REFERENCES "public"."racks"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_aisle_fk" FOREIGN KEY ("aisle_id","org_id") REFERENCES "public"."aisles"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shelves" ADD CONSTRAINT "shelves_zone_fk" FOREIGN KEY ("zone_id","org_id") REFERENCES "public"."zones"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "zones" ADD CONSTRAINT "zones_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_plants_org_status" ON "plants" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_plants_manager" ON "plants" USING btree ("manager_membership_id");--> statement-breakpoint
CREATE INDEX "idx_warehouses_org_status" ON "warehouses" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_warehouses_plant" ON "warehouses" USING btree ("plant_id");--> statement-breakpoint
CREATE INDEX "idx_warehouses_manager" ON "warehouses" USING btree ("manager_membership_id");--> statement-breakpoint
CREATE INDEX "idx_aisles_warehouse_status" ON "aisles" USING btree ("warehouse_id","status");--> statement-breakpoint
CREATE INDEX "idx_aisles_zone" ON "aisles" USING btree ("zone_id");--> statement-breakpoint
CREATE INDEX "idx_bins_warehouse_status" ON "bins" USING btree ("warehouse_id","status");--> statement-breakpoint
CREATE INDEX "idx_bins_shelf" ON "bins" USING btree ("shelf_id");--> statement-breakpoint
CREATE INDEX "idx_bins_rack" ON "bins" USING btree ("rack_id");--> statement-breakpoint
CREATE INDEX "idx_bins_aisle" ON "bins" USING btree ("aisle_id");--> statement-breakpoint
CREATE INDEX "idx_bins_zone" ON "bins" USING btree ("zone_id");--> statement-breakpoint
CREATE INDEX "idx_racks_warehouse_status" ON "racks" USING btree ("warehouse_id","status");--> statement-breakpoint
CREATE INDEX "idx_racks_aisle" ON "racks" USING btree ("aisle_id");--> statement-breakpoint
CREATE INDEX "idx_racks_zone" ON "racks" USING btree ("zone_id");--> statement-breakpoint
CREATE INDEX "idx_shelves_warehouse_status" ON "shelves" USING btree ("warehouse_id","status");--> statement-breakpoint
CREATE INDEX "idx_shelves_rack" ON "shelves" USING btree ("rack_id");--> statement-breakpoint
CREATE INDEX "idx_shelves_aisle" ON "shelves" USING btree ("aisle_id");--> statement-breakpoint
CREATE INDEX "idx_shelves_zone" ON "shelves" USING btree ("zone_id");--> statement-breakpoint
CREATE INDEX "idx_zones_warehouse_status" ON "zones" USING btree ("warehouse_id","status");