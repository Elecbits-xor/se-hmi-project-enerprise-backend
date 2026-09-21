CREATE TABLE "po_number_sequences" (
	"org_id" uuid NOT NULL,
	"series" text NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text DEFAULT 'PO/' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_po_number_sequences_org_series" UNIQUE("org_id","series")
);
--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "po_number" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "po_number" text;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD COLUMN "po_number_key" text;--> statement-breakpoint
ALTER TABLE "po_number_sequences" ADD CONSTRAINT "po_number_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "uq_po_pi_org_po_number" UNIQUE("customer_org_id","po_number_key");