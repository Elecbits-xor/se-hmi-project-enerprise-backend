CREATE TYPE "public"."offer_flag" AS ENUM('qty_bumped_to_moq', 'insufficient_stock');--> statement-breakpoint
ALTER TYPE "public"."offer_reason" ADD VALUE 'no_price' BEFORE 'auth_error';--> statement-breakpoint
ALTER TABLE "supplier_offers" ADD COLUMN "variations" jsonb;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "adjusted_qty" integer;--> statement-breakpoint
ALTER TABLE "bom_quote_offers" ADD COLUMN "flags" "offer_flag"[] DEFAULT '{}' NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_offers" DROP COLUMN "supplier_part_number";--> statement-breakpoint
ALTER TABLE "supplier_offers" DROP COLUMN "unit_price";--> statement-breakpoint
ALTER TABLE "supplier_offers" DROP COLUMN "price_breaks";--> statement-breakpoint
ALTER TABLE "supplier_offers" DROP COLUMN "stock";--> statement-breakpoint
ALTER TABLE "supplier_offers" DROP COLUMN "moq";--> statement-breakpoint
ALTER TABLE "supplier_offers" DROP COLUMN "packaging";