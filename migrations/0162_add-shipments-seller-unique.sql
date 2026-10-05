CREATE TYPE "public"."delivery_challan_purpose" AS ENUM('supply', 'job_work', 'sale_on_approval', 'sales_return', 'line_sales', 'knocked_down_supply', 'exhibition_or_fairs', 'own_use', 'export', 'recipient_not_known', 'others');--> statement-breakpoint
CREATE TYPE "public"."shipment_document_kind" AS ENUM('delivery_challan', 'e_way_bill', 'tax_invoice');--> statement-breakpoint
CREATE TYPE "public"."shipment_document_source" AS ENUM('uploaded', 'generated');--> statement-breakpoint
ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE 'delivery_challan';--> statement-breakpoint
ALTER TABLE "shipments" ADD CONSTRAINT "uq_shipments_id_seller" UNIQUE("id","seller_org_id");