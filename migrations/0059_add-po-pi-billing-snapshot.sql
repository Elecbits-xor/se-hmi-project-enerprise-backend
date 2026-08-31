ALTER TABLE "po_pi_agreements" ADD COLUMN "billing_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "shipping_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "place_of_supply" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "buyer_tax_id" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "buyer_tax_id_type" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "seller_tax_id" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "seller_tax_id_type" text;