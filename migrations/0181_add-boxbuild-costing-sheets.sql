CREATE TABLE "boxbuild_costing_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"sheet_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"actor_membership_id" uuid,
	"kind" text NOT NULL,
	"revision" integer NOT NULL,
	"note" text,
	"payload" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boxbuild_costing_sheets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"sku_code" text NOT NULL,
	"template_key" text NOT NULL,
	"stage" text DEFAULT 'calculation' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"result" jsonb NOT NULL,
	"check_result" jsonb,
	"sent_revision" integer,
	"prepared_by_membership_id" uuid,
	"checked_by_membership_id" uuid,
	"checked_at" timestamp with time zone,
	"sent_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boxbuild_costing_sheets_stage_valid" CHECK ("boxbuild_costing_sheets"."stage" IN ('calculation', 'checking', 'checked', 'sent')),
	CONSTRAINT "boxbuild_costing_sheets_revision_positive" CHECK ("boxbuild_costing_sheets"."revision" >= 1),
	CONSTRAINT "boxbuild_costing_sheets_sent_revision_range" CHECK ("boxbuild_costing_sheets"."sent_revision" IS NULL OR "boxbuild_costing_sheets"."sent_revision" BETWEEN 1 AND "boxbuild_costing_sheets"."revision")
);
--> statement-breakpoint
ALTER TABLE "boxbuild_quote_offers" ADD COLUMN "client_terms" jsonb;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_events" ADD CONSTRAINT "boxbuild_costing_events_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_events" ADD CONSTRAINT "boxbuild_costing_events_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_events" ADD CONSTRAINT "boxbuild_costing_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_sheets" ADD CONSTRAINT "boxbuild_costing_sheets_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_sheets" ADD CONSTRAINT "boxbuild_costing_sheets_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_sheets" ADD CONSTRAINT "boxbuild_costing_sheets_prepared_by_membership_id_memberships_id_fk" FOREIGN KEY ("prepared_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_costing_sheets" ADD CONSTRAINT "boxbuild_costing_sheets_checked_by_membership_id_memberships_id_fk" FOREIGN KEY ("checked_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_costing_events_sheet" ON "boxbuild_costing_events" USING btree ("sheet_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_costing_events_project" ON "boxbuild_costing_events" USING btree ("project_id","vendor_org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_costing_sheets_project_vendor" ON "boxbuild_costing_sheets" USING btree ("project_id","vendor_org_id");