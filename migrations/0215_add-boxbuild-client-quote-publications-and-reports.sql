CREATE TABLE "boxbuild_client_quote_publications" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"revision_no" integer NOT NULL,
	"source_revision" integer NOT NULL,
	"title" text NOT NULL,
	"data" jsonb NOT NULL,
	"published_at" timestamp with time zone NOT NULL,
	"published_by_membership_id" uuid,
	"superseded_at" timestamp with time zone,
	"withdrawn_at" timestamp with time zone,
	"feedback" jsonb,
	"feedback_version" integer,
	"feedback_revision" integer,
	"feedback_at" timestamp with time zone,
	"feedback_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_client_quote_publications_revision" UNIQUE("quote_id","revision_no")
);
--> statement-breakpoint
CREATE TABLE "boxbuild_client_report_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"report_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"report_kind" text NOT NULL,
	"kind" text NOT NULL,
	"revision" integer NOT NULL,
	"actor_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "boxbuild_client_report_events_kind_valid" CHECK ("boxbuild_client_report_events"."kind" IN ('published', 'withdrawn'))
);
--> statement-breakpoint
CREATE TABLE "boxbuild_client_reports" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"title" text NOT NULL,
	"data" jsonb NOT NULL,
	"revision" integer NOT NULL,
	"published_at" timestamp with time zone,
	"published_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_client_reports_project_vendor_kind" UNIQUE("project_id","vendor_org_id","kind"),
	CONSTRAINT "boxbuild_client_reports_kind_valid" CHECK ("boxbuild_client_reports"."kind" IN ('bom_analysis', 'vave'))
);
--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_publications" ADD CONSTRAINT "boxbuild_client_quote_publications_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_publications" ADD CONSTRAINT "boxbuild_client_quote_publications_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_publications" ADD CONSTRAINT "boxbuild_client_quote_publications_published_by_membership_id_memberships_id_fk" FOREIGN KEY ("published_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_publications" ADD CONSTRAINT "boxbuild_client_quote_publications_feedback_by_membership_id_memberships_id_fk" FOREIGN KEY ("feedback_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_report_events" ADD CONSTRAINT "boxbuild_client_report_events_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_report_events" ADD CONSTRAINT "boxbuild_client_report_events_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_report_events" ADD CONSTRAINT "boxbuild_client_report_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_reports" ADD CONSTRAINT "boxbuild_client_reports_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_reports" ADD CONSTRAINT "boxbuild_client_reports_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_reports" ADD CONSTRAINT "boxbuild_client_reports_published_by_membership_id_memberships_id_fk" FOREIGN KEY ("published_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_client_quote_publications_quote" ON "boxbuild_client_quote_publications" USING btree ("quote_id","revision_no" DESC NULLS LAST);--> statement-breakpoint
CREATE INDEX "idx_boxbuild_client_report_events_report" ON "boxbuild_client_report_events" USING btree ("report_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_client_report_events_project" ON "boxbuild_client_report_events" USING btree ("project_id","vendor_org_id");