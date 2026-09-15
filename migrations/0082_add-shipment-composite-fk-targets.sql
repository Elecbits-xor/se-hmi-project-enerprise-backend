CREATE TYPE "public"."grn_status" AS ENUM('draft', 'issued', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."inward_kind" AS ENUM('purchase', 'free_issue');--> statement-breakpoint
CREATE TYPE "public"."inward_source" AS ENUM('dispatch', 'manual');--> statement-breakpoint
CREATE TYPE "public"."inward_status" AS ENUM('expected', 'in_progress', 'verified', 'completed', 'cancelled');--> statement-breakpoint
CREATE TYPE "public"."material_kind" AS ENUM('component', 'pcb');--> statement-breakpoint
CREATE TYPE "public"."unit_of_measure" AS ENUM('pcs', 'panel');--> statement-breakpoint
ALTER TABLE "shipment_items" ADD CONSTRAINT "uq_shipment_items_id_shipment" UNIQUE("id","shipment_id");--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "uq_shipments_id_org_seller" UNIQUE("id","org_id","seller_org_id");--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "uq_shipments_id_order" UNIQUE("id","order_id");