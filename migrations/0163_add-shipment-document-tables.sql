CREATE TABLE "delivery_challans" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"challan_number" text NOT NULL,
	"challan_number_key" text NOT NULL,
	"challan_date" date NOT NULL,
	"purpose" "delivery_challan_purpose" NOT NULL,
	"notes" text,
	"document_key" text,
	"document_generated_at" timestamp with time zone,
	"issued_at" timestamp with time zone DEFAULT now() NOT NULL,
	"issued_by_membership_id" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_delivery_challans_org_number" UNIQUE("org_id","challan_number_key"),
	CONSTRAINT "uq_delivery_challans_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "delivery_challans_cancel_pair" CHECK (("delivery_challans"."cancelled_at" IS NULL) = ("delivery_challans"."cancel_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "shipment_documents" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"shipment_id" uuid NOT NULL,
	"kind" "shipment_document_kind" NOT NULL,
	"source" "shipment_document_source" NOT NULL,
	"document_id" uuid,
	"delivery_challan_id" uuid,
	"doc_number" text,
	"doc_date" date,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_shipment_documents_shipment_kind" UNIQUE("shipment_id","kind"),
	CONSTRAINT "shipment_documents_source_shape" CHECK (("shipment_documents"."source" = 'uploaded' AND "shipment_documents"."document_id" IS NOT NULL AND "shipment_documents"."delivery_challan_id" IS NULL)
          OR ("shipment_documents"."source" = 'generated' AND "shipment_documents"."delivery_challan_id" IS NOT NULL)),
	CONSTRAINT "shipment_documents_generated_kind" CHECK ("shipment_documents"."source" = 'uploaded' OR "shipment_documents"."kind" = 'delivery_challan')
);
--> statement-breakpoint
ALTER TABLE "delivery_challans" ADD CONSTRAINT "delivery_challans_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_challans" ADD CONSTRAINT "delivery_challans_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_challans" ADD CONSTRAINT "delivery_challans_issued_by_membership_id_memberships_id_fk" FOREIGN KEY ("issued_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_challans" ADD CONSTRAINT "delivery_challans_shipment_fk" FOREIGN KEY ("shipment_id","org_id") REFERENCES "public"."shipments"("id","seller_org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_delivery_challan_id_delivery_challans_id_fk" FOREIGN KEY ("delivery_challan_id") REFERENCES "public"."delivery_challans"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_shipment_fk" FOREIGN KEY ("shipment_id","org_id") REFERENCES "public"."shipments"("id","seller_org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "shipment_documents" ADD CONSTRAINT "shipment_documents_document_fk" FOREIGN KEY ("document_id","org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_delivery_challans_live_shipment" ON "delivery_challans" USING btree ("shipment_id") WHERE "delivery_challans"."cancelled_at" IS NULL;--> statement-breakpoint
CREATE INDEX "idx_delivery_challans_org_date" ON "delivery_challans" USING btree ("org_id","challan_date");--> statement-breakpoint
CREATE INDEX "idx_shipment_documents_shipment" ON "shipment_documents" USING btree ("shipment_id");