ALTER TABLE "inward_lines" ADD COLUMN "lot_number" text;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD COLUMN "manufacturer_lot_number" text;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD COLUMN "date_code" text;--> statement-breakpoint
ALTER TABLE "shipment_items" ADD COLUMN "manufacturer_lot_number" text;