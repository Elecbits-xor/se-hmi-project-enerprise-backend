CREATE TYPE "public"."inward_discrepancy_category" AS ENUM('shortage', 'excess', 'damage', 'mpn_mismatch', 'mislabeled', 'doc_mismatch');--> statement-breakpoint
CREATE TYPE "public"."inward_discrepancy_status" AS ENUM('open', 'resolved');--> statement-breakpoint
CREATE TABLE "inward_discrepancies" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"inward_id" uuid NOT NULL,
	"inward_line_id" uuid,
	"discrepancy_number" text NOT NULL,
	"category" "inward_discrepancy_category" NOT NULL,
	"status" "inward_discrepancy_status" DEFAULT 'open' NOT NULL,
	"affected_qty" integer,
	"remarks" text,
	"resolved_at" timestamp with time zone,
	"resolved_by_membership_id" uuid,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inward_discrepancy_number" UNIQUE("org_id","discrepancy_number")
);
--> statement-breakpoint
CREATE TABLE "inward_discrepancy_number_sequences" (
	"org_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"next_value" bigint DEFAULT 0 NOT NULL,
	"prefix" text DEFAULT 'DISC-' NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_inward_discrepancy_number_sequences" UNIQUE("org_id","year")
);
--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "po_number" text;--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "challan_number" text;--> statement-breakpoint
ALTER TABLE "inwards" ADD COLUMN "challan_date" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD CONSTRAINT "inward_discrepancies_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD CONSTRAINT "inward_discrepancies_inward_id_inwards_id_fk" FOREIGN KEY ("inward_id") REFERENCES "public"."inwards"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD CONSTRAINT "inward_discrepancies_inward_line_id_inward_lines_id_fk" FOREIGN KEY ("inward_line_id") REFERENCES "public"."inward_lines"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD CONSTRAINT "inward_discrepancies_resolved_by_membership_id_memberships_id_fk" FOREIGN KEY ("resolved_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_discrepancies" ADD CONSTRAINT "inward_discrepancies_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "inward_discrepancy_number_sequences" ADD CONSTRAINT "inward_discrepancy_number_sequences_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_inward_discrepancies_inward" ON "inward_discrepancies" USING btree ("inward_id");--> statement-breakpoint
CREATE INDEX "idx_inward_discrepancies_line" ON "inward_discrepancies" USING btree ("inward_line_id");--> statement-breakpoint
CREATE INDEX "idx_inward_discrepancies_org_status" ON "inward_discrepancies" USING btree ("org_id","status");