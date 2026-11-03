ALTER TABLE "delivery_challans" DISABLE ROW LEVEL SECURITY;--> statement-breakpoint
DROP TABLE "delivery_challans" CASCADE;--> statement-breakpoint
ALTER TABLE "shipment_documents" DROP CONSTRAINT "shipment_documents_delivery_challan_id_delivery_challans_id_fk";
--> statement-breakpoint
ALTER TABLE "shipment_documents" DROP COLUMN "delivery_challan_id";