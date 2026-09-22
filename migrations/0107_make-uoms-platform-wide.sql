CREATE TYPE "public"."uom_request_status" AS ENUM('pending', 'approved', 'rejected');--> statement-breakpoint
CREATE TABLE "uom_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"requested_by_membership_id" uuid,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"category" "uom_category" NOT NULL,
	"reason" text,
	"status" "uom_request_status" DEFAULT 'pending' NOT NULL,
	"reviewed_by_membership_id" uuid,
	"reviewed_at" timestamp with time zone,
	"reject_reason" text,
	"uom_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uom_requests_decision_chk" CHECK (("uom_requests"."status" = 'pending' AND "uom_requests"."reviewed_at" IS NULL AND "uom_requests"."uom_id" IS NULL AND "uom_requests"."reject_reason" IS NULL)
        OR ("uom_requests"."status" = 'approved' AND "uom_requests"."reviewed_at" IS NOT NULL AND "uom_requests"."uom_id" IS NOT NULL AND "uom_requests"."reject_reason" IS NULL)
        OR ("uom_requests"."status" = 'rejected' AND "uom_requests"."reviewed_at" IS NOT NULL AND "uom_requests"."uom_id" IS NULL AND "uom_requests"."reject_reason" IS NOT NULL)),
	CONSTRAINT "uom_requests_name_chk" CHECK (char_length("uom_requests"."name") BETWEEN 1 AND 60 AND "uom_requests"."name" = btrim("uom_requests"."name")),
	CONSTRAINT "uom_requests_symbol_chk" CHECK (char_length("uom_requests"."symbol") BETWEEN 1 AND 16 AND "uom_requests"."symbol" = btrim("uom_requests"."symbol")),
	CONSTRAINT "uom_requests_reason_chk" CHECK (char_length("uom_requests"."reason") <= 500 AND char_length("uom_requests"."reject_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "uoms" DROP CONSTRAINT "uq_uoms_org_code";--> statement-breakpoint
ALTER TABLE "uoms" DROP CONSTRAINT "uq_uoms_id_org";--> statement-breakpoint
ALTER TABLE "uoms" DROP CONSTRAINT "uq_uoms_org_symbol";--> statement-breakpoint
ALTER TABLE "uoms" DROP CONSTRAINT "uoms_org_id_organizations_id_fk";
--> statement-breakpoint
DROP INDEX "uq_uoms_org_name_lower";--> statement-breakpoint
DROP INDEX "idx_uoms_org_status";--> statement-breakpoint
ALTER TABLE "uom_requests" ADD CONSTRAINT "uom_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uom_requests" ADD CONSTRAINT "uom_requests_requested_by_membership_id_memberships_id_fk" FOREIGN KEY ("requested_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uom_requests" ADD CONSTRAINT "uom_requests_reviewed_by_membership_id_memberships_id_fk" FOREIGN KEY ("reviewed_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "uom_requests" ADD CONSTRAINT "uom_requests_uom_id_uoms_id_fk" FOREIGN KEY ("uom_id") REFERENCES "public"."uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_uom_requests_pending_name" ON "uom_requests" USING btree (lower("name")) WHERE "uom_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_uom_requests_org_created" ON "uom_requests" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_uom_requests_status_created" ON "uom_requests" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "uq_uoms_name_lower" ON "uoms" USING btree (lower("name"));--> statement-breakpoint
CREATE INDEX "idx_uoms_status_category" ON "uoms" USING btree ("status","category");--> statement-breakpoint
ALTER TABLE "uoms" DROP COLUMN "org_id";--> statement-breakpoint
ALTER TABLE "uoms" ADD CONSTRAINT "uq_uoms_code" UNIQUE("code");--> statement-breakpoint
ALTER TABLE "uoms" ADD CONSTRAINT "uq_uoms_symbol" UNIQUE("symbol");