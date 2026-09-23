CREATE TYPE "public"."inward_document_kind" AS ENUM('delivery_challan', 'invoice', 'purchase_order');--> statement-breakpoint
CREATE TABLE "inward_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"inward_id" uuid NOT NULL,
	"kind" "inward_document_kind" NOT NULL,
	"document_id" uuid,
	"verified_at" timestamp with time zone,
	"verified_by_membership_id" uuid,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inward_documents_inward_kind" UNIQUE("inward_id","kind"),
	CONSTRAINT "inward_documents_file_matches_kind" CHECK (("inward_documents"."kind" = 'purchase_order' AND "inward_documents"."document_id" IS NULL)
          OR ("inward_documents"."kind" = 'invoice' AND "inward_documents"."document_id" IS NOT NULL)
          OR "inward_documents"."kind" = 'delivery_challan'),
	CONSTRAINT "inward_documents_verified_pair" CHECK (("inward_documents"."verified_at" IS NULL) = ("inward_documents"."verified_by_membership_id" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "manufacturer_lot_number" text;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "manufacturer_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "physical_condition_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD COLUMN "lot_information_verified" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_inward_id_inwards_id_fk" FOREIGN KEY ("inward_id") REFERENCES "public"."inwards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_verified_by_membership_id_memberships_id_fk" FOREIGN KEY ("verified_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_inward_org_fk" FOREIGN KEY ("inward_id","org_id") REFERENCES "public"."inwards"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_documents" ADD CONSTRAINT "inward_documents_document_org_fk" FOREIGN KEY ("document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inward_documents_inward" ON "inward_documents" USING btree ("inward_id");--> statement-breakpoint
CREATE INDEX "idx_grn_lines_org_mfr_lot" ON "grn_lines" USING btree ("org_id","manufacturer_lot_number");