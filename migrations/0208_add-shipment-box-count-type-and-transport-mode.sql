CREATE TYPE "public"."shipment_transport_mode" AS ENUM('road', 'rail', 'air', 'sea', 'courier');--> statement-breakpoint
CREATE TYPE "public"."shipment_type" AS ENUM('national', 'international');--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "box_count" integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "total_weight_kg" numeric(12, 3);--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "shipment_type" "shipment_type" DEFAULT 'national' NOT NULL;--> statement-breakpoint
ALTER TABLE "shipments" ADD COLUMN "transport_mode" "shipment_transport_mode";--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "shipments_box_count_positive" CHECK ("shipments"."box_count" > 0);