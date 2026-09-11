CREATE TABLE "boxbuild_section_change_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"review_id" uuid NOT NULL,
	"note" text NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_by_membership_id" uuid,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boxbuild_section_reviews" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"section_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"status" text DEFAULT 'pending_review' NOT NULL,
	"rejection_note" text,
	"reviewed_by_membership_id" uuid,
	"reviewed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_section_reviews_vendor_section" UNIQUE("vendor_org_id","section_id")
);
--> statement-breakpoint
ALTER TABLE "boxbuild_section_change_requests" ADD CONSTRAINT "boxbuild_section_change_requests_review_id_boxbuild_section_reviews_id_fk" FOREIGN KEY ("review_id") REFERENCES "public"."boxbuild_section_reviews"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_change_requests" ADD CONSTRAINT "boxbuild_section_change_requests_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_change_requests" ADD CONSTRAINT "boxbuild_section_change_requests_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_reviews" ADD CONSTRAINT "boxbuild_section_reviews_section_id_boxbuild_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."boxbuild_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_reviews" ADD CONSTRAINT "boxbuild_section_reviews_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_reviews" ADD CONSTRAINT "boxbuild_section_reviews_reviewed_by_membership_id_memberships_id_fk" FOREIGN KEY ("reviewed_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_reviews" ADD CONSTRAINT "boxbuild_section_reviews_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_reviews" ADD CONSTRAINT "boxbuild_section_reviews_recipient_fk" FOREIGN KEY ("project_id","vendor_org_id") REFERENCES "public"."rfq_recipients"("project_id","vendor_org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_section_change_requests_review" ON "boxbuild_section_change_requests" USING btree ("review_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_section_reviews_project_vendor" ON "boxbuild_section_reviews" USING btree ("project_id","vendor_org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_section_reviews_section" ON "boxbuild_section_reviews" USING btree ("section_id");