ALTER TABLE "po_pi_agreements" ADD COLUMN "seller_billing_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "seller_ship_from_snapshot" jsonb;