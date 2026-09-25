ALTER TABLE "material_packagings" ALTER COLUMN "packaging_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ALTER COLUMN "name" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ALTER COLUMN "item_type" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "materials" ALTER COLUMN "base_uom_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "lots" ALTER COLUMN "lot_code_key" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "stock_movements" ALTER COLUMN "position_id" SET NOT NULL;--> statement-breakpoint
ALTER TABLE "grn_lines" DROP COLUMN "packaging";--> statement-breakpoint
ALTER TABLE "material_packagings" DROP COLUMN "packaging";--> statement-breakpoint
ALTER TABLE "material_packagings" DROP COLUMN "stock";--> statement-breakpoint
ALTER TABLE "materials" DROP COLUMN "location";