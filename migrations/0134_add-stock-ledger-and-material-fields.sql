CREATE TYPE "public"."bin_purpose" AS ENUM('receiving', 'storage', 'quality_hold', 'staging', 'scrap');--> statement-breakpoint
CREATE TYPE "public"."item_status" AS ENUM('active', 'inactive', 'obsolete');--> statement-breakpoint
CREATE TYPE "public"."item_tracking_method" AS ENUM('none', 'lot', 'serial');--> statement-breakpoint
CREATE TYPE "public"."lot_kind" AS ENUM('purchase', 'free_issue');--> statement-breakpoint
CREATE TYPE "public"."lot_status" AS ENUM('active', 'expired', 'consumed', 'blocked');--> statement-breakpoint
CREATE TYPE "public"."material_item_type" AS ENUM('component', 'pcb', 'enclosure');--> statement-breakpoint
CREATE TYPE "public"."quality_state" AS ENUM('quarantine', 'available', 'on_hold', 'rejected', 'scrapped');--> statement-breakpoint
CREATE TYPE "public"."rohs_status" AS ENUM('compliant', 'non_compliant', 'exempt', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."stock_source_kind" AS ENUM('grn_line', 'iqc_task', 'project', 'cycle_count', 'manual');--> statement-breakpoint
CREATE TYPE "public"."stock_transaction_kind" AS ENUM('grn_receipt', 'putaway', 'opening_balance', 'production_output', 'iqc_release', 'iqc_reject', 'use_as_is', 'scrap', 'issue_to_project', 'return_from_project', 'transfer_in', 'transfer_out', 'grn_cancel_reversal', 'adjustment_gain', 'adjustment_loss', 'cycle_count');--> statement-breakpoint
CREATE TABLE "lots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"material_id" uuid NOT NULL,
	"lot_code" text NOT NULL,
	"lot_code_key" text,
	"received_date" timestamp with time zone,
	"supplier_lot_code" text,
	"manufacturer_lot_code" text,
	"date_code" text,
	"manufacturing_date" timestamp with time zone,
	"expiry_date" timestamp with time zone,
	"supplier_org_id" uuid,
	"supplier_name" text,
	"country_of_origin" char(2),
	"rohs_status" "rohs_status" DEFAULT 'unknown' NOT NULL,
	"kind" "lot_kind" DEFAULT 'purchase' NOT NULL,
	"owner_org_id" uuid,
	"owner_project_id" uuid,
	"source_grn_line_id" uuid,
	"iqc_task_id" uuid,
	"status" "lot_status" DEFAULT 'active' NOT NULL,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_lots_material_code" UNIQUE("org_id","material_id","lot_code_key"),
	CONSTRAINT "uq_lots_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "lots_supplier_chk" CHECK (NOT ("lots"."supplier_org_id" IS NOT NULL AND "lots"."supplier_name" IS NOT NULL)),
	CONSTRAINT "lots_free_issue_has_owner_chk" CHECK ("lots"."kind" <> 'free_issue' OR ("lots"."owner_org_id" IS NOT NULL AND "lots"."owner_project_id" IS NOT NULL)),
	CONSTRAINT "lots_expiry_after_manufacture_chk" CHECK ("lots"."expiry_date" IS NULL OR "lots"."manufacturing_date" IS NULL OR "lots"."expiry_date" > "lots"."manufacturing_date")
);
--> statement-breakpoint
CREATE TABLE "stock_movements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"transaction_id" uuid NOT NULL,
	"material_id" uuid NOT NULL,
	"position_id" uuid,
	"material_packaging_id" uuid,
	"bin_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"container_id" uuid,
	"lot_id" uuid,
	"quality_state" "quality_state" NOT NULL,
	"quantity" bigint NOT NULL,
	"balance_after" bigint NOT NULL,
	"entered_quantity" bigint,
	"entered_uom_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "stock_movements_quantity_nonzero_chk" CHECK ("stock_movements"."quantity" <> 0),
	CONSTRAINT "stock_movements_balance_chk" CHECK ("stock_movements"."balance_after" >= 0)
);
--> statement-breakpoint
CREATE TABLE "stock_positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"material_id" uuid NOT NULL,
	"material_packaging_id" uuid,
	"bin_id" uuid NOT NULL,
	"warehouse_id" uuid NOT NULL,
	"container_id" uuid,
	"lot_id" uuid,
	"quality_state" "quality_state" NOT NULL,
	"quantity" bigint DEFAULT 0 NOT NULL,
	"reserved_quantity" bigint DEFAULT 0 NOT NULL,
	"first_received_at" timestamp with time zone,
	"last_movement_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_stock_positions_grain" UNIQUE NULLS NOT DISTINCT("org_id","material_id","material_packaging_id","bin_id","container_id","lot_id","quality_state"),
	CONSTRAINT "stock_positions_quantity_chk" CHECK ("stock_positions"."quantity" >= 0),
	CONSTRAINT "stock_positions_reserved_chk" CHECK ("stock_positions"."reserved_quantity" >= 0 AND "stock_positions"."reserved_quantity" <= "stock_positions"."quantity")
);
--> statement-breakpoint
CREATE TABLE "stock_transactions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"transaction_no" text,
	"kind" "stock_transaction_kind" NOT NULL,
	"source_type" "stock_source_kind",
	"source_id" uuid,
	"project_id" uuid,
	"reverses_transaction_id" uuid,
	"reason" text,
	"idempotency_key" text,
	"note" text,
	"posted_by_membership_id" uuid,
	"posted_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_stock_transactions_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "uq_stock_transactions_reverses" UNIQUE("org_id","reverses_transaction_id"),
	CONSTRAINT "stock_transactions_reason_required_chk" CHECK (("stock_transactions"."kind" NOT IN ('adjustment_gain', 'adjustment_loss', 'cycle_count')
            AND "stock_transactions"."reverses_transaction_id" IS NULL)
          OR "stock_transactions"."reason" IS NOT NULL),
	CONSTRAINT "stock_transactions_source_chk" CHECK (("stock_transactions"."source_type" IS NULL AND "stock_transactions"."source_id" IS NULL)
          OR ("stock_transactions"."source_type" IS NOT NULL AND "stock_transactions"."source_id" IS NOT NULL)
          OR ("stock_transactions"."source_type" = 'manual' AND "stock_transactions"."source_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "material_packagings" DROP CONSTRAINT "uq_inventory_packagings_item_packaging";--> statement-breakpoint
ALTER TABLE "materials" DROP CONSTRAINT "uq_inventory_items_org_mpn";--> statement-breakpoint
DROP INDEX "idx_inventory_packagings_in_stock";--> statement-breakpoint
ALTER TABLE "materials" ALTER COLUMN "mpn_key" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ALTER COLUMN "mpn" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "packaging_id" uuid;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "date_code" text;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD COLUMN "packaging_id" uuid;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD COLUMN "typical_quantity" bigint;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD COLUMN "specs" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD COLUMN "is_default_purchase" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD COLUMN "status" "item_status" DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "name" text;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "item_type" "material_item_type";--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "revision" text;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "base_uom_id" uuid;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "tracking_method" "item_tracking_method" DEFAULT 'lot' NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "shelf_life_applicable" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "min_remaining_shelf_life_days" integer;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "msl_level_id" uuid;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "is_esd_sensitive" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "min_storage_temperature_c" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "max_storage_temperature_c" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "inspection_required" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "is_stockable" boolean DEFAULT true NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "rohs_status" "rohs_status" DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "hsn_code" char(8);--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "specs" jsonb DEFAULT '{}'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ADD COLUMN "status" "item_status" DEFAULT 'active' NOT NULL;--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "warehouse_id" uuid;--> statement-breakpoint
ALTER TABLE "bins" ADD COLUMN "is_system_default" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "bins" ADD COLUMN "purpose" "bin_purpose";--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_supplier_org_id_organizations_id_fk" FOREIGN KEY ("supplier_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_owner_org_id_organizations_id_fk" FOREIGN KEY ("owner_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_owner_project_id_projects_id_fk" FOREIGN KEY ("owner_project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_source_grn_line_id_grn_lines_id_fk" FOREIGN KEY ("source_grn_line_id") REFERENCES "public"."grn_lines"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_iqc_task_id_iqc_tasks_id_fk" FOREIGN KEY ("iqc_task_id") REFERENCES "public"."iqc_tasks"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "lots" ADD CONSTRAINT "lots_material_fk" FOREIGN KEY ("material_id","org_id") REFERENCES "public"."materials"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_entered_uom_id_global_uoms_id_fk" FOREIGN KEY ("entered_uom_id") REFERENCES "public"."global_uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_transaction_fk" FOREIGN KEY ("transaction_id","org_id") REFERENCES "public"."stock_transactions"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_item_fk" FOREIGN KEY ("material_id","org_id") REFERENCES "public"."materials"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_bin_fk" FOREIGN KEY ("bin_id","org_id") REFERENCES "public"."bins"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_movements" ADD CONSTRAINT "stock_movements_lot_fk" FOREIGN KEY ("lot_id","org_id") REFERENCES "public"."lots"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_item_fk" FOREIGN KEY ("material_id","org_id") REFERENCES "public"."materials"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_bin_fk" FOREIGN KEY ("bin_id","org_id") REFERENCES "public"."bins"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_warehouse_fk" FOREIGN KEY ("warehouse_id","org_id") REFERENCES "public"."warehouses"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_positions" ADD CONSTRAINT "stock_positions_lot_fk" FOREIGN KEY ("lot_id","org_id") REFERENCES "public"."lots"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "stock_transactions" ADD CONSTRAINT "stock_transactions_posted_by_membership_id_memberships_id_fk" FOREIGN KEY ("posted_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_lots_org_mfr_code" ON "lots" USING btree ("org_id","manufacturer_lot_code");--> statement-breakpoint
CREATE INDEX "idx_lots_org_supplier_code" ON "lots" USING btree ("org_id","supplier_lot_code");--> statement-breakpoint
CREATE INDEX "idx_lots_org_expiry" ON "lots" USING btree ("org_id","expiry_date") WHERE "lots"."expiry_date" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_lots_org_material" ON "lots" USING btree ("org_id","material_id");--> statement-breakpoint
CREATE INDEX "idx_lots_source_grn_line" ON "lots" USING btree ("source_grn_line_id");--> statement-breakpoint
CREATE INDEX "idx_lots_owner" ON "lots" USING btree ("org_id","owner_org_id","owner_project_id") WHERE "lots"."kind" = 'free_issue';--> statement-breakpoint
CREATE INDEX "idx_stock_movements_transaction" ON "stock_movements" USING btree ("transaction_id");--> statement-breakpoint
CREATE INDEX "idx_stock_movements_org_item_created" ON "stock_movements" USING btree ("org_id","material_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_stock_movements_org_lot" ON "stock_movements" USING btree ("org_id","lot_id");--> statement-breakpoint
CREATE INDEX "idx_stock_movements_position" ON "stock_movements" USING btree ("org_id","material_id","bin_id","lot_id","quality_state");--> statement-breakpoint
CREATE INDEX "idx_stock_positions_org_material" ON "stock_positions" USING btree ("org_id","material_id");--> statement-breakpoint
CREATE INDEX "idx_stock_positions_org_warehouse_item" ON "stock_positions" USING btree ("org_id","warehouse_id","material_id");--> statement-breakpoint
CREATE INDEX "idx_stock_positions_bin" ON "stock_positions" USING btree ("bin_id");--> statement-breakpoint
CREATE INDEX "idx_stock_positions_org_lot" ON "stock_positions" USING btree ("org_id","lot_id");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_stock_transactions_idempotency" ON "stock_transactions" USING btree ("org_id","idempotency_key") WHERE "stock_transactions"."idempotency_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_stock_transactions_source" ON "stock_transactions" USING btree ("org_id","source_type","source_id");--> statement-breakpoint
CREATE INDEX "idx_stock_transactions_org_created" ON "stock_transactions" USING btree ("org_id","posted_at");--> statement-breakpoint
CREATE INDEX "idx_stock_transactions_org_reason" ON "stock_transactions" USING btree ("org_id","kind");--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_packaging_id_global_packagings_id_fk" FOREIGN KEY ("packaging_id") REFERENCES "public"."global_packagings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD CONSTRAINT "material_packagings_packaging_id_global_packagings_id_fk" FOREIGN KEY ("packaging_id") REFERENCES "public"."global_packagings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "materials_base_uom_id_global_uoms_id_fk" FOREIGN KEY ("base_uom_id") REFERENCES "public"."global_uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "materials_msl_level_id_global_msl_levels_id_fk" FOREIGN KEY ("msl_level_id") REFERENCES "public"."global_msl_levels"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_warehouse_id_warehouses_id_fk" FOREIGN KEY ("warehouse_id") REFERENCES "public"."warehouses"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_inventory_packagings_default" ON "material_packagings" USING btree ("material_id") WHERE "material_packagings"."is_default_purchase";--> statement-breakpoint
CREATE UNIQUE INDEX "uq_inventory_items_org_mpn" ON "materials" USING btree ("org_id","mpn_key") WHERE "materials"."mpn_key" IS NOT NULL;--> statement-breakpoint
CREATE INDEX "idx_inventory_items_name_trgm" ON "materials" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "idx_inventory_items_type" ON "materials" USING btree ("org_id","item_type");--> statement-breakpoint
CREATE INDEX "idx_inventory_items_status" ON "materials" USING btree ("org_id","status");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_bins_warehouse_system_purpose" ON "bins" USING btree ("warehouse_id","purpose") WHERE "bins"."is_system_default" = true;--> statement-breakpoint
ALTER TABLE "material_packagings" ADD CONSTRAINT "uq_inventory_packagings_item_packaging" UNIQUE("material_id","packaging_id");--> statement-breakpoint
ALTER TABLE "material_packagings" ADD CONSTRAINT "inventory_packagings_specs_object_chk" CHECK (jsonb_typeof("material_packagings"."specs") = 'object');--> statement-breakpoint
ALTER TABLE "material_packagings" ADD CONSTRAINT "inventory_packagings_typical_qty_chk" CHECK ("material_packagings"."typical_quantity" IS NULL OR "material_packagings"."typical_quantity" > 0);--> statement-breakpoint
ALTER TABLE "materials" ADD CONSTRAINT "inventory_items_shelf_life_chk" CHECK (("materials"."shelf_life_applicable" = false AND "materials"."shelf_life_days" IS NULL)
          OR ("materials"."shelf_life_applicable" = true AND "materials"."shelf_life_days" > 0));