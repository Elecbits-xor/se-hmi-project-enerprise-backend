CREATE TABLE "boxbuild_section_vendor_specs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"section_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"handled_by" text NOT NULL,
	"data" jsonb NOT NULL,
	"version" integer NOT NULL,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_section_vendor_specs_vendor_section" UNIQUE("vendor_org_id","section_id")
);
--> statement-breakpoint
ALTER TABLE "boxbuild_section_reviews" ADD COLUMN "reviewed_version" integer;--> statement-breakpoint
ALTER TABLE "boxbuild_section_vendor_specs" ADD CONSTRAINT "boxbuild_section_vendor_specs_section_id_boxbuild_sections_id_fk" FOREIGN KEY ("section_id") REFERENCES "public"."boxbuild_sections"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_vendor_specs" ADD CONSTRAINT "boxbuild_section_vendor_specs_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_vendor_specs" ADD CONSTRAINT "boxbuild_section_vendor_specs_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_vendor_specs" ADD CONSTRAINT "boxbuild_section_vendor_specs_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_section_vendor_specs" ADD CONSTRAINT "boxbuild_section_vendor_specs_recipient_fk" FOREIGN KEY ("project_id","vendor_org_id") REFERENCES "public"."rfq_recipients"("project_id","vendor_org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_section_vendor_specs_project" ON "boxbuild_section_vendor_specs" USING btree ("project_id","vendor_org_id");