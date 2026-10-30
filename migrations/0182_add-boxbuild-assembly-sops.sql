CREATE TABLE "boxbuild_assembly_sop_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sop_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"actor_membership_id" uuid,
	"kind" text NOT NULL,
	"revision" integer NOT NULL,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boxbuild_assembly_sops" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"doc_code" text NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"issued_title" text,
	"issued_data" jsonb,
	"issued_revision" integer,
	"issued_at" timestamp with time zone,
	"created_by_membership_id" uuid,
	"updated_by_membership_id" uuid,
	"issued_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_assembly_sops_project_vendor" UNIQUE("project_id","vendor_org_id"),
	CONSTRAINT "boxbuild_assembly_sops_revision_positive" CHECK ("boxbuild_assembly_sops"."revision" >= 1),
	CONSTRAINT "boxbuild_assembly_sops_issued_revision_range" CHECK ("boxbuild_assembly_sops"."issued_revision" IS NULL OR "boxbuild_assembly_sops"."issued_revision" BETWEEN 1 AND "boxbuild_assembly_sops"."revision"),
	CONSTRAINT "boxbuild_assembly_sops_issued_complete" CHECK (("boxbuild_assembly_sops"."issued_data" IS NULL) = ("boxbuild_assembly_sops"."issued_revision" IS NULL) AND ("boxbuild_assembly_sops"."issued_data" IS NULL) = ("boxbuild_assembly_sops"."issued_at" IS NULL) AND ("boxbuild_assembly_sops"."issued_data" IS NULL) = ("boxbuild_assembly_sops"."issued_title" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sop_events" ADD CONSTRAINT "boxbuild_assembly_sop_events_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sop_events" ADD CONSTRAINT "boxbuild_assembly_sop_events_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sop_events" ADD CONSTRAINT "boxbuild_assembly_sop_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sops" ADD CONSTRAINT "boxbuild_assembly_sops_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sops" ADD CONSTRAINT "boxbuild_assembly_sops_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sops" ADD CONSTRAINT "boxbuild_assembly_sops_created_by_membership_id_memberships_id_fk" FOREIGN KEY ("created_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sops" ADD CONSTRAINT "boxbuild_assembly_sops_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_assembly_sops" ADD CONSTRAINT "boxbuild_assembly_sops_issued_by_membership_id_memberships_id_fk" FOREIGN KEY ("issued_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_assembly_sop_events_sop" ON "boxbuild_assembly_sop_events" USING btree ("sop_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_assembly_sop_events_project" ON "boxbuild_assembly_sop_events" USING btree ("project_id","vendor_org_id");