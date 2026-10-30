CREATE TABLE "boxbuild_client_quote_events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"quote_id" uuid NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"actor_membership_id" uuid,
	"kind" text NOT NULL,
	"revision" integer NOT NULL,
	"note" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "boxbuild_client_quotes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"project_id" uuid NOT NULL,
	"vendor_org_id" uuid NOT NULL,
	"title" text NOT NULL,
	"stage" text DEFAULT 'draft' NOT NULL,
	"revision" integer DEFAULT 1 NOT NULL,
	"data" jsonb NOT NULL,
	"approved_revision" integer,
	"approved_by_membership_id" uuid,
	"approved_at" timestamp with time zone,
	"published_data" jsonb,
	"published_title" text,
	"published_revision" integer,
	"published_by_membership_id" uuid,
	"published_at" timestamp with time zone,
	"updated_by_membership_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "uq_boxbuild_client_quotes_project_vendor" UNIQUE("project_id","vendor_org_id"),
	CONSTRAINT "boxbuild_client_quotes_stage_valid" CHECK ("boxbuild_client_quotes"."stage" IN ('draft', 'approved')),
	CONSTRAINT "boxbuild_client_quotes_revision_positive" CHECK ("boxbuild_client_quotes"."revision" >= 1),
	CONSTRAINT "boxbuild_client_quotes_approved_revision_range" CHECK ("boxbuild_client_quotes"."approved_revision" IS NULL OR "boxbuild_client_quotes"."approved_revision" BETWEEN 1 AND "boxbuild_client_quotes"."revision"),
	CONSTRAINT "boxbuild_client_quotes_published_revision_range" CHECK ("boxbuild_client_quotes"."published_revision" IS NULL OR "boxbuild_client_quotes"."published_revision" BETWEEN 1 AND "boxbuild_client_quotes"."revision"),
	CONSTRAINT "boxbuild_client_quotes_approved_complete" CHECK (("boxbuild_client_quotes"."stage" = 'approved') = ("boxbuild_client_quotes"."approved_revision" IS NOT NULL) AND ("boxbuild_client_quotes"."approved_revision" IS NULL) = ("boxbuild_client_quotes"."approved_at" IS NULL)),
	CONSTRAINT "boxbuild_client_quotes_published_complete" CHECK (("boxbuild_client_quotes"."published_data" IS NULL) = ("boxbuild_client_quotes"."published_revision" IS NULL) AND ("boxbuild_client_quotes"."published_data" IS NULL) = ("boxbuild_client_quotes"."published_at" IS NULL) AND ("boxbuild_client_quotes"."published_data" IS NULL) = ("boxbuild_client_quotes"."published_title" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_events" ADD CONSTRAINT "boxbuild_client_quote_events_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_events" ADD CONSTRAINT "boxbuild_client_quote_events_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quote_events" ADD CONSTRAINT "boxbuild_client_quote_events_actor_membership_id_memberships_id_fk" FOREIGN KEY ("actor_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quotes" ADD CONSTRAINT "boxbuild_client_quotes_project_id_boxbuild_projects_id_fk" FOREIGN KEY ("project_id") REFERENCES "public"."boxbuild_projects"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quotes" ADD CONSTRAINT "boxbuild_client_quotes_vendor_org_id_organizations_id_fk" FOREIGN KEY ("vendor_org_id") REFERENCES "public"."organizations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quotes" ADD CONSTRAINT "boxbuild_client_quotes_approved_by_membership_id_memberships_id_fk" FOREIGN KEY ("approved_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quotes" ADD CONSTRAINT "boxbuild_client_quotes_published_by_membership_id_memberships_id_fk" FOREIGN KEY ("published_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "boxbuild_client_quotes" ADD CONSTRAINT "boxbuild_client_quotes_updated_by_membership_id_memberships_id_fk" FOREIGN KEY ("updated_by_membership_id") REFERENCES "public"."memberships"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "idx_boxbuild_client_quote_events_quote" ON "boxbuild_client_quote_events" USING btree ("quote_id","created_at");--> statement-breakpoint
CREATE INDEX "idx_boxbuild_client_quote_events_project" ON "boxbuild_client_quote_events" USING btree ("project_id","vendor_org_id");