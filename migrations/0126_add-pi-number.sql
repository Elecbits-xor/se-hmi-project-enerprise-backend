ALTER TABLE "po_pi_agreements" ADD COLUMN "pi_number" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "pi_number_key" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "uq_po_pi_org_pi_number" UNIQUE("vendor_org_id","pi_number_key");