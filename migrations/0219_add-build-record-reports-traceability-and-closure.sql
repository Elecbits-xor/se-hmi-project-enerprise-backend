CREATE TABLE "boxbuild_project_closures" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"mode" text NOT NULL,
	"completed_on" date NOT NULL,
	"delivered_units" integer NOT NULL,
	"note" text,
	"closed_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_project_closures_project" UNIQUE("project_id"),
	CONSTRAINT "boxbuild_project_closures_mode_valid" CHECK ("boxbuild_project_closures"."mode" IN ('executed_offline'))
);
--> statement-breakpoint
CREATE TABLE "boxbuild_record_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"details" jsonb NOT NULL,
	"actor_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boxbuild_record_events_kind_valid" CHECK ("boxbuild_record_events"."kind" IN ('vendor_record_saved', 'trace_setup_saved', 'trace_cartons_saved', 'trace_units_saved', 'closure_saved', 'closure_withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "boxbuild_trace_cartons" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"carton_id" text NOT NULL,
	"packed_at" timestamp with time zone,
	"unit_count" integer NOT NULL,
	"standee_packs" jsonb NOT NULL,
	"dispatch_invoice" text,
	"dispatched_on" date,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_trace_cartons_project_carton" UNIQUE("project_id","carton_id")
);
--> statement-breakpoint
CREATE TABLE "boxbuild_trace_profiles" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"stages" jsonb NOT NULL,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_trace_profiles_project" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "boxbuild_trace_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"imei" text NOT NULL,
	"chip_id" text,
	"pcb_id" text,
	"battery_sn" text,
	"cable_id" text,
	"carton_id" text,
	"status" text NOT NULL,
	"status_note" text,
	"stages" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_trace_units_project_imei" UNIQUE("project_id","imei"),
	CONSTRAINT "boxbuild_trace_units_status_valid" CHECK ("boxbuild_trace_units"."status" IN ('dispatched', 'packed', 'in_progress', 'failed', 'scrapped'))
);
--> statement-breakpoint
CREATE TABLE "boxbuild_vendor_records" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"data" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_vendor_records_project_vendor_kind" UNIQUE("project_id","vendor_org_id","kind"),
	CONSTRAINT "boxbuild_vendor_records_kind_valid" CHECK ("boxbuild_vendor_records"."kind" IN ('sourcing', 'documents'))
);
--> statement-breakpoint
ALTER TABLE "boxbuild_client_reports" DROP CONSTRAINT "boxbuild_client_reports_kind_valid";--> statement-breakpoint
ALTER TABLE "boxbuild_project_closures" ADD CONSTRAINT "boxbuild_project_closures_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_project_closures" ADD CONSTRAINT "boxbuild_project_closures_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_project_closures" ADD CONSTRAINT "boxbuild_project_closures_closed_by_membership_id_memberships_id_fk" FOREIGN KEY ("closed_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_record_events" ADD CONSTRAINT "boxbuild_record_events_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_record_events" ADD CONSTRAINT "boxbuild_record_events_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_record_events" ADD CONSTRAINT "boxbuild_record_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_cartons" ADD CONSTRAINT "boxbuild_trace_cartons_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_cartons" ADD CONSTRAINT "boxbuild_trace_cartons_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_profiles" ADD CONSTRAINT "boxbuild_trace_profiles_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_profiles" ADD CONSTRAINT "boxbuild_trace_profiles_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_profiles" ADD CONSTRAINT "boxbuild_trace_profiles_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_units" ADD CONSTRAINT "boxbuild_trace_units_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_trace_units" ADD CONSTRAINT "boxbuild_trace_units_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_vendor_records" ADD CONSTRAINT "boxbuild_vendor_records_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_vendor_records" ADD CONSTRAINT "boxbuild_vendor_records_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_vendor_records" ADD CONSTRAINT "boxbuild_vendor_records_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_record_events_project" ON "boxbuild_record_events" USING btree ("project_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_trace_units_project_carton" ON "boxbuild_trace_units" USING btree ("project_id","carton_id");--> statement-breakpoint
ALTER TABLE "boxbuild_client_reports" ADD CONSTRAINT "boxbuild_client_reports_kind_valid" CHECK ("boxbuild_client_reports"."kind" IN ('bom_analysis', 'vave', 'costing', 'benchmark', 'timeline', 'bom_record', 'production_record'));