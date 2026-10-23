ALTER TABLE "po_pi_agreements" ADD COLUMN "po_document_id" uuid;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "pi_document_id" uuid;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "po_document_hash" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "pi_document_hash" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_po_document_fk" FOREIGN KEY ("po_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_pi_document_fk" FOREIGN KEY ("pi_document_id") REFERENCES "public"."documents"("id") ON DELETE set null ON UPDATE no action;