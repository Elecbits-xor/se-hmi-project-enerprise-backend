CREATE TYPE "public"."vendor_return_note_type" AS ENUM('return', 'replacement');--> statement-breakpoint
ALTER TYPE "public"."org_code_sequence_kind" ADD VALUE 'vendor_return_note';--> statement-breakpoint
CREATE TABLE "vendor_return_notes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"org_id" uuid NOT NULL,
	"note_number" text NOT NULL,
	"note_type" "vendor_return_note_type" NOT NULL,
	"vendor_org_id" uuid,
	"vendor_name" text NOT NULL,
	"project_id" uuid,
	"remarks" text,
	"vendor_address_snapshot" jsonb,
	"sender_address_snapshot" jsonb,
	"created_by_membership_id" uuid,
	"created_by_name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_vendor_return_notes_org_number" UNIQUE("org_id","note_number")
);
--> statement-breakpoint
ALTER TABLE "ncrs" ADD COLUMN "vendor_return_note_id" uuid;--> statement-breakpoint
ALTER TABLE "vendor_return_notes" ADD CONSTRAINT "vendor_return_notes_org_id_organizations_id_fk" FOREIGN KEY ("org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_return_notes" ADD CONSTRAINT "vendor_return_notes_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_return_notes" ADD CONSTRAINT "vendor_return_notes_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_return_notes" ADD CONSTRAINT "vendor_return_notes_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_vendor_return_notes_org_created" ON "vendor_return_notes" USING btree ("org_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_vendor_return_notes_vendor" ON "vendor_return_notes" USING btree ("vendor_org_id");--> statement-breakpoint
ALTER TABLE "ncrs" ADD CONSTRAINT "ncrs_vendor_return_note_id_vendor_return_notes_id_fk" FOREIGN KEY ("vendor_return_note_id") REFERENCES "public"."vendor_return_notes"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_materials_org_spec_category" ON "materials" USING btree ("org_id",("specs"->>'category')) WHERE "materials"."item_type" = 'component';--> statement-breakpoint
CREATE INDEX "idx_ncrs_vendor_return_note" ON "ncrs" USING btree ("vendor_return_note_id");