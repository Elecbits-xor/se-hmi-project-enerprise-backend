CREATE TABLE "boxbuild_production" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"priority" text,
	"target_delivery_date" date,
	"project_manager_name" text,
	"project_manager_role" text,
	"is_on_hold" boolean DEFAULT false NOT NULL,
	"hold_reason" text,
	"held_from_phase" text,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_production_project" UNIQUE("project_id")
);
--> statement-breakpoint
CREATE TABLE "boxbuild_production_media" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"rework_ticket_id" uuid,
	"document_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"caption" text DEFAULT '' NOT NULL,
	"captured_at" timestamp with time zone DEFAULT now() NOT NULL,
	"uploaded_by_membership_id" uuid
);
--> statement-breakpoint
CREATE TABLE "boxbuild_production_stages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"status" text DEFAULT 'NOT_STARTED' NOT NULL,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_production_stages_project_stage" UNIQUE("project_id","stage")
);
--> statement-breakpoint
CREATE TABLE "boxbuild_rework_tickets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"station" text NOT NULL,
	"stage" text NOT NULL,
	"defect_category" text NOT NULL,
	"severity" text NOT NULL,
	"status" text DEFAULT 'PENDING' NOT NULL,
	"issue_description" text NOT NULL,
	"root_cause" text,
	"rework_action" text,
	"technician" text,
	"logged_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boxbuild_unit_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"unit_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"stage" text NOT NULL,
	"verdict" text NOT NULL,
	"measurements" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"note" text,
	"recorded_by_membership_id" uuid,
	"recorded_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boxbuild_units" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"org_id" uuid NOT NULL,
	"serial_number" text NOT NULL,
	"current_stage" text DEFAULT 'productAssembly' NOT NULL,
	"status" text DEFAULT 'IN_PROGRESS' NOT NULL,
	"built_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_units_project_serial" UNIQUE("project_id","serial_number")
);
--> statement-breakpoint
ALTER TABLE "boxbuild_production" ADD CONSTRAINT "boxbuild_production_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_production" ADD CONSTRAINT "boxbuild_production_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_production_media" ADD CONSTRAINT "boxbuild_production_media_rework_ticket_id_boxbuild_rework_tickets_id_fk" FOREIGN KEY ("rework_ticket_id") REFERENCES "public"."boxbuild_rework_tickets"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_production_media" ADD CONSTRAINT "boxbuild_production_media_document_id_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."documents"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_production_media" ADD CONSTRAINT "boxbuild_production_media_uploaded_by_membership_id_memberships_id_fk" FOREIGN KEY ("uploaded_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_production_media" ADD CONSTRAINT "boxbuild_production_media_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_production_stages" ADD CONSTRAINT "boxbuild_production_stages_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_rework_tickets" ADD CONSTRAINT "boxbuild_rework_tickets_unit_id_boxbuild_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."boxbuild_units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_rework_tickets" ADD CONSTRAINT "boxbuild_rework_tickets_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_unit_runs" ADD CONSTRAINT "boxbuild_unit_runs_unit_id_boxbuild_units_id_fk" FOREIGN KEY ("unit_id") REFERENCES "public"."boxbuild_units"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_unit_runs" ADD CONSTRAINT "boxbuild_unit_runs_recorded_by_membership_id_memberships_id_fk" FOREIGN KEY ("recorded_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_unit_runs" ADD CONSTRAINT "boxbuild_unit_runs_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_units" ADD CONSTRAINT "boxbuild_units_project_fk" FOREIGN KEY ("project_id","org_id") REFERENCES "public"."boxbuild_projects"("id","org_id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_production_org" ON "boxbuild_production" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_production_media_project" ON "boxbuild_production_media" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_production_media_ticket" ON "boxbuild_production_media" USING btree ("rework_ticket_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_production_stages_org" ON "boxbuild_production_stages" USING btree ("org_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_rework_tickets_project" ON "boxbuild_rework_tickets" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_rework_tickets_unit" ON "boxbuild_rework_tickets" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_unit_runs_unit" ON "boxbuild_unit_runs" USING btree ("unit_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_unit_runs_project" ON "boxbuild_unit_runs" USING btree ("project_id");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_units_org" ON "boxbuild_units" USING btree ("org_id");