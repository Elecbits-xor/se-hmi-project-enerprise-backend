CREATE TYPE "public"."po_pi_status" AS ENUM('po_issued', 'po_accepted', 'pi_issued', 'pi_accepted', 'po_rejected', 'pi_rejected', 'cancelled');--> statement-breakpoint
CREATE TABLE "po_pi_agreements" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"customer_org_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"status" "po_pi_status" DEFAULT 'po_issued' NOT NULL,
	"po_rejection_note" text,
	"pi_rejection_note" text,
	"po_document_key" text,
	"pi_document_key" text,
	"issued_by_membership_id" uuid,
	"po_responded_by_membership_id" uuid,
	"pi_issued_by_membership_id" uuid,
	"pi_responded_by_membership_id" uuid,
	"po_issued_at" timestamp with time zone,
	"po_responded_at" timestamp with time zone,
	"pi_issued_at" timestamp with time zone,
	"pi_responded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_po_pi_project_vendor" UNIQUE("project_id","vendor_org_id")
);
--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_issued_by_membership_id_memberships_id_fk" FOREIGN KEY ("issued_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_po_responded_by_membership_id_memberships_id_fk" FOREIGN KEY ("po_responded_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_pi_issued_by_membership_id_memberships_id_fk" FOREIGN KEY ("pi_issued_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_pi_responded_by_membership_id_memberships_id_fk" FOREIGN KEY ("pi_responded_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "po_pi_agreements" ADD CONSTRAINT "po_pi_agreements_project_fk" FOREIGN KEY ("project_id","customer_org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_po_pi_vendor" ON "po_pi_agreements" USING btree ("vendor_org_id");--> statement-breakpoint
CREATE INDEX "idx_po_pi_project" ON "po_pi_agreements" USING btree ("project_id");