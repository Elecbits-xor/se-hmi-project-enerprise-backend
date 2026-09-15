CREATE TABLE "grn_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"grn_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"inward_id" uuid NOT NULL,
	"inward_line_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"lot_number" text,
	"received_qty" integer NOT NULL,
	"accepted_qty" integer,
	"rejected_qty" integer,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_grn_lines_grn_line_no" UNIQUE("grn_id","line_no"),
	CONSTRAINT "uq_grn_lines_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "uq_grn_lines_id_grn" UNIQUE("id","grn_id"),
	CONSTRAINT "grn_lines_line_no_positive" CHECK ("grn_lines"."line_no" > 0),
	CONSTRAINT "grn_lines_received_qty_positive" CHECK ("grn_lines"."received_qty" > 0),
	CONSTRAINT "grn_lines_accepted_qty_non_negative" CHECK ("grn_lines"."accepted_qty" IS NULL OR "grn_lines"."accepted_qty" >= 0),
	CONSTRAINT "grn_lines_rejected_qty_non_negative" CHECK ("grn_lines"."rejected_qty" IS NULL OR "grn_lines"."rejected_qty" >= 0),
	CONSTRAINT "grn_lines_verdict_within_received" CHECK (COALESCE("grn_lines"."accepted_qty", 0) + COALESCE("grn_lines"."rejected_qty", 0) <= "grn_lines"."received_qty")
);
--> statement-breakpoint
CREATE TABLE "grn_number_sequences" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text DEFAULT 'GRN-' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "grns" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"inward_id" uuid NOT NULL,
	"grn_number" text NOT NULL,
	"grn_number_key" text NOT NULL,
	"status" "grn_status" DEFAULT 'draft' NOT NULL,
	"remarks" text,
	"cancellation_reason" text,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_grns_org_number" UNIQUE("org_id","grn_number_key"),
	CONSTRAINT "uq_grns_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "uq_grns_id_inward" UNIQUE("id","inward_id"),
	CONSTRAINT "grns_cancellation_reason_requires_cancelled" CHECK ("grns"."cancellation_reason" IS NULL OR "grns"."status" = 'cancelled')
);
--> statement-breakpoint
CREATE TABLE "inward_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"inward_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"line_no" integer NOT NULL,
	"shipment_id" uuid,
	"shipment_item_id" uuid,
	"order_id" uuid,
	"order_item_id" uuid,
	"component_id" uuid,
	"mpn" text,
	"manufacturer" text,
	"description" text,
	"material_kind" "material_kind",
	"unit" "unit_of_measure",
	"expected_qty" integer,
	"received_qty" integer,
	"remarks" text,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inward_lines_inward_line_no" UNIQUE("inward_id","line_no"),
	CONSTRAINT "uq_inward_lines_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "uq_inward_lines_id_inward" UNIQUE("id","inward_id"),
	CONSTRAINT "inward_lines_line_no_positive" CHECK ("inward_lines"."line_no" > 0),
	CONSTRAINT "inward_lines_expected_qty_positive" CHECK ("inward_lines"."expected_qty" IS NULL OR "inward_lines"."expected_qty" > 0),
	CONSTRAINT "inward_lines_received_qty_non_negative" CHECK ("inward_lines"."received_qty" IS NULL OR "inward_lines"."received_qty" >= 0),
	CONSTRAINT "inward_lines_has_a_quantity" CHECK ("inward_lines"."expected_qty" IS NOT NULL OR "inward_lines"."received_qty" IS NOT NULL),
	CONSTRAINT "inward_lines_has_identity" CHECK ("inward_lines"."component_id" IS NOT NULL OR "inward_lines"."order_item_id" IS NOT NULL OR "inward_lines"."mpn" IS NOT NULL OR "inward_lines"."description" IS NOT NULL),
	CONSTRAINT "inward_lines_shipment_item_requires_shipment" CHECK ("inward_lines"."shipment_item_id" IS NULL OR "inward_lines"."shipment_id" IS NOT NULL),
	CONSTRAINT "inward_lines_order_item_requires_order" CHECK ("inward_lines"."order_item_id" IS NULL OR "inward_lines"."order_id" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "inward_number_sequences" (
	"org_id" uuid PRIMARY KEY NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text DEFAULT 'IN-' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "inwards" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"vendor_org_id" uuid,
	"vendor_name" text,
	"shipment_id" uuid,
	"inward_number" text NOT NULL,
	"inward_number_key" text NOT NULL,
	"order_id" uuid,
	"project_id" uuid,
	"status" "inward_status" DEFAULT 'expected' NOT NULL,
	"source" "inward_source" DEFAULT 'dispatch' NOT NULL,
	"kind" "inward_kind" DEFAULT 'purchase' NOT NULL,
	"expected_delivery_at" timestamp with time zone,
	"arrived_at" timestamp with time zone,
	"vehicle_number" text,
	"expected_carton_count" integer,
	"received_carton_count" integer,
	"remarks" text,
	"cancellation_reason" text,
	"verified_at" timestamp with time zone,
	"verified_by_membership_id" uuid,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inwards_org_number" UNIQUE("org_id","inward_number_key"),
	CONSTRAINT "uq_inwards_shipment" UNIQUE("shipment_id"),
	CONSTRAINT "uq_inwards_id_org" UNIQUE("id","org_id"),
	CONSTRAINT "uq_inwards_id_shipment" UNIQUE("id","shipment_id"),
	CONSTRAINT "uq_inwards_id_order" UNIQUE("id","order_id"),
	CONSTRAINT "inwards_dispatch_has_shipment" CHECK ("inwards"."source" = 'manual' OR "inwards"."shipment_id" IS NOT NULL),
	CONSTRAINT "inwards_dispatch_has_no_author" CHECK ("inwards"."source" = 'manual' OR "inwards"."created_by_membership_id" IS NULL),
	CONSTRAINT "inwards_has_sender" CHECK ("inwards"."vendor_org_id" IS NOT NULL OR "inwards"."vendor_name" IS NOT NULL),
	CONSTRAINT "inwards_shipment_requires_vendor_org" CHECK ("inwards"."shipment_id" IS NULL OR "inwards"."vendor_org_id" IS NOT NULL),
	CONSTRAINT "inwards_cancellation_reason_requires_cancelled" CHECK ("inwards"."cancellation_reason" IS NULL OR "inwards"."status" = 'cancelled'),
	CONSTRAINT "inwards_carton_counts_non_negative" CHECK (("inwards"."expected_carton_count" IS NULL OR "inwards"."expected_carton_count" >= 0)
          AND ("inwards"."received_carton_count" IS NULL OR "inwards"."received_carton_count" >= 0)),
	CONSTRAINT "inwards_free_issue_has_project" CHECK ("inwards"."kind" <> 'free_issue' OR "inwards"."project_id" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_grn_id_grns_id_fk" FOREIGN KEY ("grn_id") REFERENCES "public"."grns"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_grn_org_fk" FOREIGN KEY ("grn_id","org_id") REFERENCES "public"."grns"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_grn_inward_fk" FOREIGN KEY ("grn_id","inward_id") REFERENCES "public"."grns"("id","inward_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_lines" ADD CONSTRAINT "grn_lines_inward_line_fk" FOREIGN KEY ("inward_line_id","inward_id") REFERENCES "public"."inward_lines"("id","inward_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grn_number_sequences" ADD CONSTRAINT "grn_number_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_inward_id_inwards_id_fk" FOREIGN KEY ("inward_id") REFERENCES "public"."inwards"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "grns" ADD CONSTRAINT "grns_inward_org_fk" FOREIGN KEY ("inward_id","org_id") REFERENCES "public"."inwards"("id","org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_inward_id_inwards_id_fk" FOREIGN KEY ("inward_id") REFERENCES "public"."inwards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_component_id_components_id_fk" FOREIGN KEY ("component_id") REFERENCES "public"."components"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_inward_org_fk" FOREIGN KEY ("inward_id","org_id") REFERENCES "public"."inwards"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_inward_shipment_fk" FOREIGN KEY ("inward_id","shipment_id") REFERENCES "public"."inwards"("id","shipment_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_shipment_item_fk" FOREIGN KEY ("shipment_item_id","shipment_id") REFERENCES "public"."shipment_items"("id","shipment_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_inward_order_fk" FOREIGN KEY ("inward_id","order_id") REFERENCES "public"."inwards"("id","order_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_lines" ADD CONSTRAINT "inward_lines_order_item_fk" FOREIGN KEY ("order_item_id","order_id") REFERENCES "public"."order_items"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_number_sequences" ADD CONSTRAINT "inward_number_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_shipment_id_shipments_id_fk" FOREIGN KEY ("shipment_id") REFERENCES "public"."shipments"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_verified_by_membership_id_memberships_id_fk" FOREIGN KEY ("verified_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_shipment_fk" FOREIGN KEY ("shipment_id","org_id","vendor_org_id") REFERENCES "public"."shipments"("id","org_id","seller_org_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inwards" ADD CONSTRAINT "inwards_shipment_order_fk" FOREIGN KEY ("shipment_id","order_id") REFERENCES "public"."shipments"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_grn_lines_grn" ON "grn_lines" USING btree ("grn_id","line_no");--> statement-breakpoint
CREATE INDEX "idx_grn_lines_inward_line" ON "grn_lines" USING btree ("inward_line_id");--> statement-breakpoint
CREATE INDEX "idx_grn_lines_org_lot" ON "grn_lines" USING btree ("org_id","lot_number");--> statement-breakpoint
CREATE INDEX "idx_grns_org_status" ON "grns" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_grns_inward" ON "grns" USING btree ("inward_id");--> statement-breakpoint
CREATE INDEX "idx_inward_lines_inward" ON "inward_lines" USING btree ("inward_id","line_no");--> statement-breakpoint
CREATE INDEX "idx_inward_lines_shipment_item" ON "inward_lines" USING btree ("shipment_item_id");--> statement-breakpoint
CREATE INDEX "idx_inward_lines_order_item" ON "inward_lines" USING btree ("order_item_id");--> statement-breakpoint
CREATE INDEX "idx_inward_lines_org_component" ON "inward_lines" USING btree ("org_id","component_id");--> statement-breakpoint
CREATE INDEX "idx_inwards_org_status" ON "inwards" USING btree ("org_id","status");--> statement-breakpoint
CREATE INDEX "idx_inwards_org_expected_delivery" ON "inwards" USING btree ("org_id","expected_delivery_at");--> statement-breakpoint
CREATE INDEX "idx_inwards_vendor" ON "inwards" USING btree ("vendor_org_id");--> statement-breakpoint
CREATE INDEX "idx_inwards_shipment" ON "inwards" USING btree ("shipment_id");--> statement-breakpoint
CREATE INDEX "idx_inwards_order" ON "inwards" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "idx_inwards_project" ON "inwards" USING btree ("project_id");