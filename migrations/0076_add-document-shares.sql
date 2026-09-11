CREATE TABLE "document_shares" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"shared_by_org_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"shared_with_org_id" uuid NOT NULL,
	"shared_with_portal" "portal_type" NOT NULL,
	"note" text,
	"shared_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_document_shares_document_project_audience" UNIQUE("document_id","project_id","shared_with_org_id","shared_with_portal")
);
--> statement-breakpoint
ALTER TABLE "documents" DROP CONSTRAINT "documents_project_fk";
--> statement-breakpoint
DROP INDEX "idx_documents_project";--> statement-breakpoint
ALTER TABLE "document_shares" ADD CONSTRAINT "document_shares_project_id_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_shares" ADD CONSTRAINT "document_shares_shared_with_org_id_organizations_id_fk" FOREIGN KEY ("shared_with_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_shares" ADD CONSTRAINT "document_shares_shared_by_membership_id_memberships_id_fk" FOREIGN KEY ("shared_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "document_shares" ADD CONSTRAINT "document_shares_document_fk" FOREIGN KEY ("document_id","shared_by_org_id") REFERENCES "public"."documents"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_document_shares_project_audience" ON "document_shares" USING btree ("project_id","shared_with_org_id","shared_with_portal");--> statement-breakpoint
CREATE INDEX "idx_document_shares_audience" ON "document_shares" USING btree ("shared_with_org_id","shared_with_portal");--> statement-breakpoint
CREATE INDEX "idx_document_shares_document" ON "document_shares" USING btree ("document_id");--> statement-breakpoint
ALTER TABLE "documents" DROP COLUMN "project_id";