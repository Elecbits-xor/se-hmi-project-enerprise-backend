CREATE TABLE "project_references" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"referenced_project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"note" text,
	"created_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "project_references_not_self" CHECK ("project_references"."project_id" <> "project_references"."referenced_project_id")
);
--> statement-breakpoint
ALTER TABLE "project_references" ADD CONSTRAINT "project_references_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_references" ADD CONSTRAINT "project_references_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "project_references" ADD CONSTRAINT "project_references_referenced_fk" FOREIGN KEY ("referenced_project_id","org_id") REFERENCES "public"."projects"("id","org_id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "uq_project_references_pair" ON "project_references" USING btree (least("project_id", "referenced_project_id"),greatest("project_id", "referenced_project_id"));--> statement-breakpoint
CREATE INDEX "idx_project_references_project" ON "project_references" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_project_references_referenced" ON "project_references" USING btree ("referenced_project_id");