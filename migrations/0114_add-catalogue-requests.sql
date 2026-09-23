CREATE TABLE "catalogue_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" "catalogue_kind" NOT NULL,
	"org_id" uuid NOT NULL,
	"requested_by_membership_id" uuid,
	"name" text NOT NULL,
	"symbol" text NOT NULL,
	"category" "uom_category",
	"reason" text,
	"status" "catalogue_request_status" DEFAULT 'pending' NOT NULL,
	"reviewed_by_membership_id" uuid,
	"reviewed_at" timestamp with time zone,
	"reject_reason" text,
	"uom_id" uuid,
	"packaging_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "catalogue_requests_category_chk" CHECK (("catalogue_requests"."kind" = 'uom' AND "catalogue_requests"."category" IS NOT NULL)
        OR ("catalogue_requests"."kind" = 'packaging' AND "catalogue_requests"."category" IS NULL)),
	CONSTRAINT "catalogue_requests_decision_chk" CHECK (("catalogue_requests"."status" = 'pending' AND "catalogue_requests"."reviewed_at" IS NULL AND "catalogue_requests"."uom_id" IS NULL AND "catalogue_requests"."packaging_id" IS NULL AND "catalogue_requests"."reject_reason" IS NULL)
        OR ("catalogue_requests"."status" = 'approved' AND "catalogue_requests"."reviewed_at" IS NOT NULL AND "catalogue_requests"."reject_reason" IS NULL
            AND (("catalogue_requests"."kind" = 'uom' AND "catalogue_requests"."uom_id" IS NOT NULL AND "catalogue_requests"."packaging_id" IS NULL)
              OR ("catalogue_requests"."kind" = 'packaging' AND "catalogue_requests"."packaging_id" IS NOT NULL AND "catalogue_requests"."uom_id" IS NULL)))
        OR ("catalogue_requests"."status" = 'rejected' AND "catalogue_requests"."reviewed_at" IS NOT NULL AND "catalogue_requests"."uom_id" IS NULL AND "catalogue_requests"."packaging_id" IS NULL AND "catalogue_requests"."reject_reason" IS NOT NULL)),
	CONSTRAINT "catalogue_requests_name_chk" CHECK (char_length("catalogue_requests"."name") BETWEEN 1 AND 60 AND "catalogue_requests"."name" = btrim("catalogue_requests"."name")),
	CONSTRAINT "catalogue_requests_symbol_chk" CHECK (char_length("catalogue_requests"."symbol") BETWEEN 1 AND 60 AND "catalogue_requests"."symbol" = btrim("catalogue_requests"."symbol")),
	CONSTRAINT "catalogue_requests_reason_chk" CHECK (char_length("catalogue_requests"."reason") <= 500 AND char_length("catalogue_requests"."reject_reason") <= 500)
);
--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_requested_by_membership_id_memberships_id_fk" FOREIGN KEY ("requested_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_reviewed_by_membership_id_memberships_id_fk" FOREIGN KEY ("reviewed_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_uom_id_uoms_id_fk" FOREIGN KEY ("uom_id") REFERENCES "public"."uoms"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "catalogue_requests" ADD CONSTRAINT "catalogue_requests_packaging_id_packagings_id_fk" FOREIGN KEY ("packaging_id") REFERENCES "public"."packagings"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_catalogue_requests_pending_name" ON "catalogue_requests" USING btree ("kind",lower("name")) WHERE "catalogue_requests"."status" = 'pending';--> statement-breakpoint
CREATE INDEX "idx_catalogue_requests_org_created" ON "catalogue_requests" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_catalogue_requests_status_kind" ON "catalogue_requests" USING btree ("status","kind","created_at");